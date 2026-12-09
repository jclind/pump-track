import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  addWorkout,
  deleteWorkout,
  getUniqueTitles,
  getWorkouts,
  importWorkouts,
  updateExercise,
  updateWorkout,
} from './tracker'
import { parseExercise } from '../util/parseExercise'
import { hasMoreResults } from '../util/hasMoreResults'
import { ExercisesServerDataType, WorkoutDataType } from '../types'

const fake = await vi.hoisted(async () =>
  (await import('./testing/fakeFirestore')).createFakeFirestore()
)

vi.mock('firebase/firestore', () => fake.module)
vi.mock('./firestore', () => ({
  auth: { currentUser: { uid: 'u1' } },
  db: {},
  firebaseFunctions: {},
}))
vi.mock('./auth', () => ({ updateUserActivity: async () => {} }))
const callable = vi.hoisted(() => vi.fn())
vi.mock('firebase/functions', () => ({
  httpsCallable: () => callable,
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

type TitleCounts = Record<string, number>
const userDoc = () =>
  fake.docs.get('usersData/u1') as
    { workoutTitles?: TitleCounts; exerciseTitles?: TitleCounts } | undefined
const exerciseDocs = () =>
  [...fake.docs.entries()]
    .filter(([path]) => path.startsWith('usersData/u1/exercises/'))
    .map(([, data]) => data as ExercisesServerDataType)
const workoutDoc = (id: string) =>
  fake.docs.get(`usersData/u1/workouts/${id}`) as WorkoutDataType | undefined

const workout = (
  name: string,
  lines: string[],
  date: number | null = new Date(2026, 9, 1).getTime()
): WorkoutDataType => {
  const id = `w-${name}-${lines.length}-${date}`
  return {
    id,
    name,
    date,
    exercises: lines.map((line, i) => parseExercise(line, `${id}-ex-${i}`)),
  }
}

const setOnline = (onLine: boolean) =>
  Object.defineProperty(window.navigator, 'onLine', {
    value: onLine,
    configurable: true,
  })

beforeEach(() => {
  fake.docs.clear()
  fake.batchSizes.length = 0
  fake.state.failCommit = false
  fake.state.openAfter = null
  fake.state.commits = 0
  fake.openCommits.length = 0
  callable.mockClear()
  setOnline(true)
})

describe('importWorkouts', () => {
  it('stores workouts, exercises, and title counts in one pass', async () => {
    const result = await importWorkouts([
      workout('Push', ['Bench 135 3x5', 'dips 0 3x10']),
      workout('push', ['bench 140 3x5']),
    ])

    expect(result.map(w => w.name)).toEqual(['push', 'push'])
    expect(userDoc()!.workoutTitles).toEqual({ push: 2 })
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 2, dips: 1 })
    expect(exerciseDocs()).toHaveLength(3)
    expect(exerciseDocs().every(ex => ex.name === ex.name.toLowerCase())).toBe(
      true
    )
  })

  it('gives a dateless workout and its exercises the same timestamp', async () => {
    const [stored] = await importWorkouts([
      workout('legs', ['squat 225 5'], null),
    ])

    expect(stored.date).toEqual(expect.any(Number))
    expect(workoutDoc(stored.id)!.date).toBe(stored.date)
    expect(exerciseDocs()[0].workoutDate).toBe(stored.date)
  })

  it('writes in batches under the 500 write limit', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `curl ${i} 10`)
    await importWorkouts([workout('a', lines), workout('b', lines)])

    expect(fake.batchSizes.length).toBeGreaterThan(1)
    expect(Math.max(...fake.batchSizes)).toBeLessThan(500)
    // 602 docs plus one titles write per batch.
    expect(fake.batchSizes.reduce((a, b) => a + b, 0)).toBe(
      602 + fake.batchSizes.length
    )
  })

  it('refuses input with no titled workout and writes nothing', async () => {
    await expect(
      importWorkouts([workout('  ', ['bench 100 5'])])
    ).rejects.toThrow('No workouts with a title found')
    expect(fake.docs.size).toBe(0)
  })

  it('rejects when a write fails', async () => {
    fake.state.failCommit = true

    await expect(
      importWorkouts([workout('push', ['bench 1 1'])])
    ).rejects.toThrow('permission-denied')
  })
})

describe('deleteWorkout', () => {
  it('deletes the exercises and takes the titles out of the counts', async () => {
    const [push] = await importWorkouts([
      workout('push', ['bench 135 5', 'dips 0 10']),
      workout('push', ['bench 140 5'], new Date(2026, 9, 2).getTime()),
    ])

    await deleteWorkout(push.id)

    expect(fake.docs.has(`usersData/u1/workouts/${push.id}`)).toBe(false)
    expect(exerciseDocs()).toHaveLength(1)
    expect(userDoc()!.workoutTitles).toEqual({ push: 1 })
    // A count at 0 stays in the map. getUniqueTitles hides it.
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 1, dips: 0 })
  })

  it('rejects when the delete fails, so the UI does not report success', async () => {
    const [push] = await importWorkouts([workout('push', ['bench 135 5'])])
    fake.state.failCommit = true

    await expect(deleteWorkout(push.id)).rejects.toThrow('permission-denied')
    expect(userDoc()!.workoutTitles).toEqual({ push: 1 })
  })
})

describe('updateExercise', () => {
  it('takes the old name from the exercise doc when the caller copy is stale', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    const id = stored.exercises[0].id
    // Another device renamed bench to squat; this list still says bench.
    await updateExercise(stored, parseExercise('squat 135 5', id))

    await updateExercise(stored, parseExercise('row 135 5', id))

    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0, squat: 0, row: 1 })
  })

  it('saves with the caller copy when the exercise read never answers', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    const realGetDoc = fake.module.getDoc
    fake.module.getDoc = () => new Promise(() => {})
    vi.useFakeTimers()
    try {
      const saving = updateExercise(
        stored,
        parseExercise('row 135 5', stored.exercises[0].id)
      )
      await vi.advanceTimersByTimeAsync(2000)
      await saving
    } finally {
      vi.useRealTimers()
      fake.module.getDoc = realGetDoc
    }

    expect(exerciseDocs()[0].name).toBe('row')
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0, row: 1 })
  })

  it('lowercases the name, recomputes maxWeight, and moves the title count', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    const edited = parseExercise(
      'Incline Bench 155 5 / 165 3',
      stored.exercises[0].id
    )

    const list = await updateExercise(stored, edited)

    const [exerciseDoc] = exerciseDocs()
    expect(exerciseDoc.name).toBe('incline bench')
    expect(exerciseDoc.maxWeight).toBe(165)
    expect(list[0].originalString).toBe('Incline Bench 155 5 / 165 3')
    expect(workoutDoc(stored.id)!.exercises[0].originalString).toBe(
      'Incline Bench 155 5 / 165 3'
    )
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0, 'incline bench': 1 })
  })

  it('removes the exercises doc when the new text has no name', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])

    await updateExercise(stored, parseExercise('135 5', stored.exercises[0].id))

    expect(exerciseDocs()).toHaveLength(0)
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 0 })
  })

  it('creates the exercises doc when a nameless line gets a name', async () => {
    const [stored] = await importWorkouts([workout('push', ['135 5'])])
    expect(exerciseDocs()).toHaveLength(0)

    await updateExercise(
      stored,
      parseExercise('bench 135 5', stored.exercises[0].id)
    )

    expect(exerciseDocs()).toEqual([
      expect.objectContaining({
        name: 'bench',
        workoutID: stored.id,
        workoutDate: stored.date,
        index: 0,
        maxWeight: 135,
      }),
    ])
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 1 })
  })
})

describe('updateWorkout', () => {
  it('stores a renamed title lowercased and trimmed', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])

    await updateWorkout(stored, { name: '  Push Day ' })

    expect(workoutDoc(stored.id)!.name).toBe('push day')
    expect(userDoc()!.workoutTitles).toEqual({ push: 0, 'push day': 1 })
  })
})

describe('getWorkouts', () => {
  it('counts only the workouts that match the name filter', async () => {
    await importWorkouts([
      workout('push', ['bench 135 5']),
      workout('pull', ['rows 100 5']),
      workout('pull', ['rows 105 5'], new Date(2026, 9, 3).getTime()),
    ])

    const res = await getWorkouts(15, null, 'push')

    expect(res!.totalResults).toBe(1)
    expect(res!.data.map(w => w.name)).toEqual(['push'])
  })
})

describe('title counts', () => {
  it('sums duplicate titles into one increment each', async () => {
    await importWorkouts([
      workout('Push', ['Bench 135 5', 'bench 140 5', 'DB. Press 50 10']),
      workout('push', ['bench 145 5'], new Date(2026, 9, 2).getTime()),
    ])

    expect(userDoc()!.workoutTitles).toEqual({ push: 2 })
    // A dot in a title stays one key, because the write is a merge, not a
    // dotted field path.
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 3, 'db. press': 1 })
  })

  it('keeps titles counted before, and adds to them', async () => {
    fake.docs.set('usersData/u1', { workoutTitles: { push: 4, legs: 1 } })

    await importWorkouts([workout('push', ['bench 135 5'])])

    expect(userDoc()!.workoutTitles).toEqual({ push: 5, legs: 1 })
  })

  it('hides a title once its count reaches 0', async () => {
    const [push] = await importWorkouts([workout('push', ['bench 135 5'])])
    await importWorkouts([workout('legs', ['squat 225 5'])])

    await deleteWorkout(push.id)

    expect(userDoc()!.workoutTitles).toEqual({ push: 0, legs: 1 })
    expect(await getUniqueTitles('workoutTitles')).toEqual(['legs'])
  })

  it('leaves a title alone when an edit keeps it', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    const writesBefore = fake.batchSizes.length

    await updateExercise(
      stored,
      parseExercise('Bench 155 5', stored.exercises[0].id)
    )

    expect(userDoc()!.exerciseTitles).toEqual({ bench: 1 })
    // The edit is one batch with two writes: the workout and the exercise.
    expect(fake.batchSizes.slice(writesBefore)).toEqual([2])
  })
})

describe('one batch per edit', () => {
  it('writes the workout, the exercise, and the title change together', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    const before = fake.batchSizes.length

    await updateExercise(
      stored,
      parseExercise('row 100 5', stored.exercises[0].id)
    )

    expect(fake.batchSizes.slice(before)).toEqual([3])
  })

  it('refuses the whole edit when the batch fails', async () => {
    const [stored] = await importWorkouts([workout('push', ['bench 135 5'])])
    fake.state.failCommit = true

    await expect(
      updateExercise(stored, parseExercise('row 100 5', stored.exercises[0].id))
    ).rejects.toThrow('permission-denied')
    expect(exerciseDocs()[0].name).toBe('bench')
    expect(workoutDoc(stored.id)!.exercises[0].name).toBe('bench')
    expect(userDoc()!.exerciseTitles).toEqual({ bench: 1 })
  })
})

describe('writeId', () => {
  it('goes on the workout doc for a save, an import, and an edit', async () => {
    const saved = await addWorkout('push', [{ id: 'e1', text: 'bench 135 5' }])
    const saveId = workoutDoc(saved!.id)!.writeId
    expect(saveId).toEqual(expect.any(String))

    const imported = await importWorkouts([
      workout('a', ['curl 20 10']),
      workout('b', ['curl 25 10']),
    ])
    const importIds = imported.map(w => workoutDoc(w.id)!.writeId)
    // One id for the whole import.
    expect(new Set(importIds).size).toBe(1)
    expect(importIds[0]).not.toBe(saveId)

    await updateWorkout(imported[0], { name: 'c' })
    expect(workoutDoc(imported[0].id)!.writeId).not.toBe(importIds[0])
  })
})

describe('chunks on workout boundaries', () => {
  it('never splits a workout across two batches', async () => {
    // 4 workouts of 1 + 149 docs: two fit in 450 with the titles write,
    // three don't.
    const lines = Array.from({ length: 149 }, (_, i) => `curl ${i} 10`)
    const workouts = ['a', 'b', 'c', 'd'].map(name => workout(name, lines))

    await importWorkouts(workouts)

    expect(fake.batchSizes).toEqual([301, 301])
    expect(userDoc()!.workoutTitles).toEqual({ a: 1, b: 1, c: 1, d: 1 })
  })

  it('returns while the last chunk is still open, with every chunk in the cache', async () => {
    vi.useFakeTimers()
    try {
      fake.state.openAfter = 1
      const lines = Array.from({ length: 149 }, (_, i) => `curl ${i} 10`)
      const done = importWorkouts(['a', 'b', 'c'].map(n => workout(n, lines)))

      await vi.advanceTimersByTimeAsync(3000)
      const imported = await done

      expect(imported).toHaveLength(3)
      expect(fake.openCommits).toHaveLength(1)
      // The open chunk carries its own titles, so the counts match the
      // workouts the cache shows.
      expect(userDoc()!.workoutTitles).toEqual({ a: 1, b: 1, c: 1 })
      expect(exerciseDocs()).toHaveLength(447)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the failed chip, not a toast, when a chunk is refused after the import returned', async () => {
    const toast = (await import('react-hot-toast')).default
    const { getSyncSnapshot, resetSync } = await import('./sync')
    // Earlier tests leave offline writes open, which would hide the chip.
    resetSync()
    setOnline(false)
    fake.state.openAfter = 0

    await importWorkouts([workout('a', ['curl 20 10'])])
    fake.openCommits[0].reject(new Error('permission-denied'))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(getSyncSnapshot()).toMatchObject({
      state: 'failed',
      label: 'Import',
    })
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringContaining("Import didn't save"),
      expect.anything()
    )
  })
})

describe('no totals callable', () => {
  it('saves, imports, edits, and deletes without calling a function', async () => {
    const saved = await addWorkout('push', [{ id: 'e1', text: 'bench 135 5' }])
    const [stored] = await importWorkouts([workout('legs', ['squat 225 5'])])
    await updateExercise(
      stored,
      parseExercise('row 100 5', stored.exercises[0].id)
    )
    await deleteWorkout(saved!.id)

    expect(callable).not.toHaveBeenCalled()
  })
})

describe('list counts', () => {
  it('falls back to a full page when the count is unknown', () => {
    expect(hasMoreResults(null, 15, { length: 15 }, 15)).toBe(true)
    expect(hasMoreResults(null, 20, { length: 5 }, 15)).toBe(false)
    expect(hasMoreResults(30, 15, { length: 15 }, 15)).toBe(true)
    expect(hasMoreResults(15, 15, { length: 15 }, 15)).toBe(false)
  })
})
