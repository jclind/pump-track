import {
  DocumentData,
  DocumentReference,
  FieldValue,
  QueryDocumentSnapshot,
  WriteBatch,
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  setDoc,
  startAfter,
  where,
  writeBatch,
} from 'firebase/firestore'
import {
  CurrentWorkoutType,
  ExerciseDataType,
  ExercisePRWeightOBJ,
  ExercisesServerDataType,
  WorkoutDataType,
} from '../types'
import { auth, db } from './firestore'
import { v4 as uuidv4 } from 'uuid'
import { parseExercise } from '../util/parseExercise'
import { getTitleAndDate } from '../util/getTitleAndDate'
import { updateUserActivity } from './auth'
import toast from 'react-hot-toast'
import { calculateMaxWeight } from '../util/calculateMaxWeight'
import { errorMessage } from '../util/errorMessage'
import { SyncWrite, isOffline, saveWrites } from './sync'

// Kept here for the callers and tests that import them from tracker.
export { SERVER_WAIT_MS, waitForCommit } from './sync'

// Firestore allows 500 writes per batch.
export const WRITES_PER_BATCH = 450

// Enough for a year of daily entries, with room for two a day.
const CHART_RESULTS_LIMIT = 750

// How long a list waits for its total count once its page has loaded.
const COUNT_WAIT_MS = 2000

const showError = (error: unknown) => {
  console.log(error)
  toast.error(errorMessage(error), { position: 'bottom-center' })
}

const normalizeTitle = (title: string) => title.toLowerCase().trim()

// Goes on every workout doc this client writes, so the sync journal (PR 12)
// can tell whether a write queued before a reload reached the server.
const newWriteId = () => uuidv4()

// Title count changes, summed per title first: an object can hold a key once,
// so two bench lines as {bench: increment(1)} would count 1. A title whose
// sum is 0 is left out. Counts that reach 0 stay in the map; the reader hides
// them.
type TitleChanges = Record<string, number>
const addTitles = (
  changes: TitleChanges,
  titles: (string | null | undefined)[],
  by: 1 | -1
) => {
  titles.forEach(title => {
    const name = title ? normalizeTitle(title) : ''
    if (name) changes[name] = (changes[name] || 0) + by
  })
  return changes
}
const toIncrements = (changes: TitleChanges) => {
  const out: Record<string, FieldValue> = {}
  Object.entries(changes).forEach(([title, n]) => {
    if (n !== 0) out[title] = increment(n)
  })
  return out
}

// One set with merge on usersData/{uid}. Never updateDoc with
// 'workoutTitles.' + title: a title like "db. press" would split on the dot.
// Returns the number of writes it added (0 or 1).
const addTitlesWrite = (
  batch: WriteBatch,
  userDataRef: DocumentReference,
  workoutTitles: TitleChanges,
  exerciseTitles: TitleChanges
) => {
  const data: Record<string, Record<string, FieldValue>> = {}
  const w = toIncrements(workoutTitles)
  const e = toIncrements(exerciseTitles)
  if (Object.keys(w).length) data.workoutTitles = w
  if (Object.keys(e).length) data.exerciseTitles = e
  if (Object.keys(data).length === 0) return 0
  batch.set(userDataRef, data, { merge: true })
  return 1
}

// A write with no data is a delete.
type PendingWrite = { ref: DocumentReference; data?: DocumentData }

// One workout with its exercise docs and the title changes they make. A group
// never spans two batches.
type WorkoutGroup = {
  writes: PendingWrite[]
  workoutTitles: TitleChanges
  exerciseTitles: TitleChanges
}

// Packs groups into batches of at most WRITES_PER_BATCH writes, splitting
// only between workouts, and starts every commit at once. Each batch carries
// its own title changes, so a batch that fails leaves the counts matching the
// workouts that did save. Starting the commits together means an offline
// import queues every batch instead of waiting on the first.
const commitGroups = (
  userDataRef: DocumentReference,
  groups: WorkoutGroup[]
): SyncWrite[] => {
  const writes: SyncWrite[] = []
  let ops: PendingWrite[] = []
  let workoutTitles: TitleChanges = {}
  let exerciseTitles: TitleChanges = {}
  const flush = () => {
    if (ops.length === 0) return
    const batchOps = ops
    const batchWorkoutTitles = workoutTitles
    const batchExerciseTitles = exerciseTitles
    // One journal entry per batch, on its first workout doc.
    const first = batchOps.find(
      ({ ref }) => ref.path.split('/').slice(-2)[0] === 'workouts'
    )
    const writeId = (first?.data as { writeId?: string } | undefined)?.writeId
    writes.push({
      // Builds a fresh batch each time, so Retry can run it again.
      start: () => {
        const batch = writeBatch(db)
        batchOps.forEach(({ ref, data }) => {
          if (data) batch.set(ref, data)
          else batch.delete(ref)
        })
        addTitlesWrite(
          batch,
          userDataRef,
          batchWorkoutTitles,
          batchExerciseTitles
        )
        return batch.commit()
      },
      journal: first
        ? first.data
          ? writeId
            ? { writeId, path: first.ref.path, kind: 'set' }
            : null
          : { writeId: newWriteId(), path: first.ref.path, kind: 'delete' }
        : null,
    })
    ops = []
    workoutTitles = {}
    exerciseTitles = {}
  }
  groups.forEach(group => {
    // +1 leaves room for the titles write.
    if (
      ops.length > 0 &&
      ops.length + group.writes.length + 1 > WRITES_PER_BATCH
    )
      flush()
    ops.push(...group.writes)
    Object.entries(group.workoutTitles).forEach(([t, n]) => {
      workoutTitles[t] = (workoutTitles[t] || 0) + n
    })
    Object.entries(group.exerciseTitles).forEach(([t, n]) => {
      exerciseTitles[t] = (exerciseTitles[t] || 0) + n
    })
  })
  flush()
  return writes
}

// One exercises doc per named exercise. Nameless ones, like a line with only
// numbers, stay in the workout doc but are left out of history.
const exerciseDocWrites = (
  userDataRef: DocumentReference,
  exercises: ExerciseDataType[],
  workoutID: string,
  workoutDate: number
): { writes: PendingWrite[]; titles: string[] } => {
  const writes: PendingWrite[] = []
  const titles: string[] = []
  exercises.forEach((exercise, idx) => {
    const name = normalizeTitle(exercise.name)
    if (!name) return
    titles.push(name)
    writes.push({
      ref: doc(userDataRef, 'exercises', exercise.id),
      data: {
        ...exercise,
        name,
        workoutID,
        workoutDate,
        index: idx,
        maxWeight: calculateMaxWeight(exercise.weights),
      },
    })
  })
  return { writes, titles }
}

const workoutGroup = (
  userDataRef: DocumentReference,
  workoutData: WorkoutDataType,
  writeId: string
): WorkoutGroup => {
  const { writes, titles } = exerciseDocWrites(
    userDataRef,
    workoutData.exercises,
    workoutData.id,
    workoutData.date!
  )
  return {
    writes: [
      {
        ref: doc(userDataRef, 'workouts', workoutData.id),
        data: { ...workoutData, writeId },
      },
      ...writes,
    ],
    workoutTitles: addTitles({}, [workoutData.name], 1),
    exerciseTitles: addTitles({}, titles, 1),
  }
}

// Profile totals come from triggers on the workout and exercise docs, so no
// save here calls a function.
export const addWorkout = async (
  name: string,
  exercises: {
    id: string
    text: string
  }[]
): Promise<WorkoutDataType | undefined> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const workoutID = uuidv4()
      const parsedExercises: ExerciseDataType[] = exercises.map(ex => {
        return parseExercise(ex.text, ex.id)
      })

      const { title: workoutTitle, date } = getTitleAndDate(name)
      const workoutDate = date || new Date().getTime()

      const userDataRef = doc(db, 'usersData', uid)

      const workoutData: WorkoutDataType = {
        name: workoutTitle,
        date: workoutDate,
        exercises: parsedExercises,
        id: workoutID,
      }

      const writes = commitGroups(userDataRef, [
        workoutGroup(userDataRef, workoutData, newWriteId()),
      ])
      await saveWrites(writes, { label: 'Workout' })
      updateUserActivity().catch((error: unknown) => console.log(error))

      return workoutData
    } catch (error) {
      showError(error)
    }
  }
}

// Throws on failure so the caller can keep its form open and say why.
// Returns the workouts as stored, with a date filled in where none was given.
export const importWorkouts = async (
  workouts: WorkoutDataType[]
): Promise<WorkoutDataType[]> => {
  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error('Sign in to import workouts')

  const titled = workouts.filter(workout => normalizeTitle(workout.name))
  if (titled.length === 0) throw new Error('No workouts with a title found')

  const userDataRef = doc(db, 'usersData', uid)
  // A workout typed without a date gets the same time on its workout doc
  // and its exercises docs.
  const now = Date.now()
  // One id for the whole import. The journal checks it on the first workout.
  const writeId = newWriteId()

  const imported = titled.map(workout => ({
    ...workout,
    name: normalizeTitle(workout.name),
    date: workout.date ?? now,
  }))
  const writes = commitGroups(
    userDataRef,
    imported.map(workoutData => workoutGroup(userDataRef, workoutData, writeId))
  )
  await saveWrites(writes, { label: 'Import' })
  return imported
}

// Throws on failure, so the caller doesn't report a delete that didn't happen.
// The reads come from the cache when the device is offline.
export const deleteWorkout = async (workoutID: string) => {
  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error('Sign in to delete workouts')

  const userDataRef = doc(db, 'usersData', uid)
  const workoutDocRef = doc(userDataRef, 'workouts', workoutID)
  const exercisesRef = collection(userDataRef, 'exercises')

  const workoutSnapshot = await getDoc(workoutDocRef)
  const workout = workoutSnapshot.exists()
    ? (workoutSnapshot.data() as WorkoutDataType)
    : null

  // Exercise doc ids and names: the query finds every doc for this workout,
  // and the workout doc covers any the cache doesn't hold yet.
  const names = new Map<string, string>()
  workout?.exercises?.forEach(exercise => {
    const name = normalizeTitle(exercise.name || '')
    if (name) names.set(exercise.id, name)
  })
  const exercisesQuerySnapshot = await getDocs(
    query(exercisesRef, where('workoutID', '==', workoutID))
  )
  exercisesQuerySnapshot.forEach(exerciseDoc => {
    const name = (exerciseDoc.data() as ExercisesServerDataType).name
    names.set(exerciseDoc.id, name ? normalizeTitle(name) : '')
  })

  const group: WorkoutGroup = {
    writes: [
      { ref: workoutDocRef },
      ...[...names.keys()].map(id => ({ ref: doc(exercisesRef, id) })),
    ],
    workoutTitles: addTitles({}, workout ? [workout.name] : [], -1),
    exerciseTitles: addTitles({}, [...names.values()], -1),
  }
  await saveWrites(commitGroups(userDataRef, [group]), { label: 'Delete' })
}

export const searchExercises = async (
  queryText: string
): Promise<ExerciseDataType | undefined> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const exercisesRef = collection(userDataRef, 'exercises')

      const q = query(
        exercisesRef,
        where('name', '>=', queryText),
        where('name', '<=', queryText + ''),
        orderBy('name'),
        orderBy('workoutDate', 'desc'),
        limit(1)
      )

      const dataArr: ExerciseDataType[] = []
      const querySnapshot = await getDocs(q)
      querySnapshot.forEach(doc => {
        dataArr.push(doc.data() as ExerciseDataType)
      })

      return dataArr[0]
    } catch (error) {
      showError(error)
    }
  }
}

export const getUniqueTitles = async (
  field: 'workoutTitles' | 'exerciseTitles'
): Promise<string[] | undefined> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)

      const userDataDoc = await getDoc(userDataRef)
      const titles = userDataDoc.data()?.[field] || null

      if (!titles) return []

      const sortedTitles = Object.keys(titles)
        .filter(title => titles[title] > 0)
        .sort(function (a, b) {
          return titles[b] - titles[a]
        })
      return sortedTitles
    } catch (error) {
      showError(error)
    }
  }
}

// A list's total comes from the server only, so it fails offline. The page
// shows without it: null means "unknown", and the list falls back to
// "more if this page was full".
const countOrNull = (q: Parameters<typeof getCountFromServer>[0]) =>
  getCountFromServer(q).then(
    snapshot => snapshot.data().count as number | null,
    (error: unknown) => {
      console.log(error)
      return null
    }
  )
const waitForCount = async (count: Promise<number | null>) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), COUNT_WAIT_MS)
  })
  try {
    return await Promise.race([count, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export const queryAllSingleExercise = async (
  exerciseName: string,
  resultsPerPage = 10,
  lastDoc: QueryDocumentSnapshot<DocumentData, DocumentData> | null = null
) => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const exercisesRef = collection(userDataRef, 'exercises')

      let q
      if (lastDoc) {
        q = query(
          exercisesRef,
          where('name', '==', exerciseName.toLowerCase()),
          orderBy('workoutDate', 'desc'),
          startAfter(lastDoc),
          limit(resultsPerPage)
        )
      } else {
        q = query(
          exercisesRef,
          where('name', '==', exerciseName.toLowerCase()),
          orderBy('workoutDate', 'desc'),
          limit(resultsPerPage)
        )
      }
      const countQuery = query(
        exercisesRef,
        where('name', '==', exerciseName.toLowerCase())
      )
      const count = countOrNull(countQuery)

      const results: ExercisesServerDataType[] = []
      const querySnapshot = await getDocs(q)
      const totalResults = await waitForCount(count)
      const newLastDoc = querySnapshot.docs[querySnapshot.docs.length - 1]
      querySnapshot.forEach(doc => {
        results.push(doc.data() as ExercisesServerDataType)
      })

      return { data: results, lastDoc: newLastDoc, totalResults }
    } catch (error) {
      showError(error)
    }
  }
}

// Throws on failure; the Charts page shows the error and clears its spinner.
export const queryChartExerciseData = async (
  exerciseName: string,
  earliestDate: number
): Promise<{ data: ExercisesServerDataType[] } | undefined> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    const userDataRef = doc(db, 'usersData', uid)
    const exercisesRef = collection(userDataRef, 'exercises')

    const q = query(
      exercisesRef,
      where('name', '==', exerciseName.toLowerCase()),
      where('workoutDate', '>=', earliestDate),
      orderBy('workoutDate', 'desc'),
      limit(CHART_RESULTS_LIMIT)
    )

    const results: ExercisesServerDataType[] = []
    const querySnapshot = await getDocs(q)
    querySnapshot.forEach(doc => {
      results.push(doc.data() as ExercisesServerDataType)
    })

    return { data: results }
  }
}

export const getSingleExercisePR = async (
  exerciseName: string
): Promise<undefined | ExercisePRWeightOBJ> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const exercisesRef = collection(userDataRef, 'exercises')

      const q = query(
        exercisesRef,
        where('name', '==', exerciseName.toLowerCase()),
        orderBy('maxWeight', 'desc'),
        orderBy('workoutDate', 'asc'),
        limit(1)
      )

      const querySnapshot = await getDocs(q)
      let maxWeight: number | null = null
      let workoutDate: number | null = null
      querySnapshot.forEach(doc => {
        const data = doc.data() as ExercisesServerDataType
        maxWeight = data.maxWeight
        workoutDate = data.workoutDate
      })

      return { maxWeight, workoutDate }
    } catch (error) {
      showError(error)
    }
  }
}

export const getWorkouts = async (
  resultsPerPage = 10,
  lastDoc: QueryDocumentSnapshot<DocumentData, DocumentData> | null = null,
  workoutNameQuery: string | null
) => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const workoutsRef = collection(userDataRef, 'workouts')

      let filtered = query(workoutsRef)
      if (workoutNameQuery) {
        filtered = query(filtered, where('name', '==', workoutNameQuery))
      }
      let q = query(filtered, orderBy('date', 'desc'), limit(resultsPerPage))
      if (lastDoc) {
        q = query(q, startAfter(lastDoc))
      }

      const count = countOrNull(filtered)

      const querySnapshot = await getDocs(q)
      const totalResults = await waitForCount(count)
      const workouts: WorkoutDataType[] = []
      const newLastDoc = querySnapshot.docs[querySnapshot.docs.length - 1]
      querySnapshot.forEach(doc => {
        const data = doc.data() as WorkoutDataType
        workouts.push(data)
      })

      return { data: workouts, lastDoc: newLastDoc, totalResults }
    } catch (error) {
      showError(error)
    }
  }
}
export const getMostRecentWorkout = async () => {
  try {
    const workoutRes = await getWorkouts(1, null, null)
    const workoutData = workoutRes?.data[0] || null
    return workoutData
  } catch (error) {
    showError(error)
  }
}
export const getNumberOfTotalWorkouts = async (): Promise<
  number | undefined
> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const workoutsRef = collection(userDataRef, 'workouts')
      const totalResultsSnapshot = await getCountFromServer(workoutsRef)
      const totalResults = totalResultsSnapshot.data().count
      return totalResults
    } catch (error) {
      showError(error)
    }
  }
}
export const getNumberOfTotalExercises = async (): Promise<
  number | undefined
> => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)
      const exercisesRef = collection(userDataRef, 'exercises')
      const totalResultsSnapshot = await getCountFromServer(exercisesRef)
      const totalResults = totalResultsSnapshot.data().count
      return totalResults
    } catch (error) {
      showError(error)
    }
  }
}
// How long an edit waits to read the exercise doc before it uses the
// workout copy instead.
const EXERCISE_READ_WAIT_MS = 2000

// The exercise's current name, from its doc on the server. The caller's
// workout copy may be stale against another device, so the doc wins. Offline,
// on a read error, or after EXERCISE_READ_WAIT_MS, this returns null and the
// caller uses its copy, so an edit never waits on the network.
const readExerciseName = async (
  ref: DocumentReference
): Promise<string | null> => {
  if (isOffline()) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), EXERCISE_READ_WAIT_MS)
  })
  const read = getDoc(ref).then(
    snapshot => {
      if (snapshot.metadata?.fromCache) return null
      if (!snapshot.exists()) return ''
      const name = (snapshot.data() as ExercisesServerDataType).name
      return normalizeTitle(name || '')
    },
    () => null
  )
  try {
    return await Promise.race([read, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// Saves one edited exercise of a past workout: the workout doc, the exercise
// doc, and the title change go in one batch, so they can't land apart.
// Throws on failure, so the caller can put the old text back.
// The old name comes from the exercise doc when it can be read in time, and
// from the caller's workout copy otherwise. The doc exists only if the old
// text had a name, as exerciseDocWrites writes it.
export const updateExercise = async (
  workout: WorkoutDataType,
  updatedExerciseData: ExerciseDataType
) => {
  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error('Sign in to edit workouts')

  const exerciseID = updatedExerciseData.id
  const userDataRef = doc(db, 'usersData', uid)
  const workoutDocRef = doc(userDataRef, 'workouts', workout.id)
  const exerciseDocRef = doc(userDataRef, 'exercises', exerciseID)

  const index = workout.exercises.findIndex(ex => ex.id === exerciseID)
  const previous = index >= 0 ? workout.exercises[index] : null
  const copyName = previous ? normalizeTitle(previous.name || '') : ''
  const oldName = (await readExerciseName(exerciseDocRef)) ?? copyName
  const updatedExerciseList = workout.exercises.map(ex =>
    ex.id === exerciseID ? updatedExerciseData : ex
  )
  const name = normalizeTitle(updatedExerciseData.name)

  const writeId = newWriteId()
  const start = () => {
    const batch = writeBatch(db)
    batch.update(workoutDocRef, {
      exercises: updatedExerciseList,
      writeId,
    })
    if (name) {
      batch.set(exerciseDocRef, {
        ...updatedExerciseData,
        name,
        workoutID: workout.id,
        workoutDate: workout.date ?? Date.now(),
        index,
        maxWeight: calculateMaxWeight(updatedExerciseData.weights),
      })
    } else if (oldName) {
      batch.delete(exerciseDocRef)
    }
    if (name !== oldName) {
      addTitlesWrite(
        batch,
        userDataRef,
        {},
        addTitles(addTitles({}, [name], 1), [oldName], -1)
      )
    }
    return batch.commit()
  }
  await saveWrites(
    [{ start, journal: { writeId, path: workoutDocRef.path, kind: 'set' } }],
    { label: 'Edit' }
  )
  return updatedExerciseList
}

// Throws on failure, so the caller can put the old title back.
export const updateWorkout = async (
  currWorkoutData: WorkoutDataType,
  updatedData: { name?: string; date?: number }
) => {
  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error('Sign in to edit workouts')

  const workoutID = currWorkoutData.id
  const userDataRef = doc(db, 'usersData', uid)
  const workoutDocRef = doc(userDataRef, 'workouts', workoutID)
  const data = { ...updatedData }
  if (data.name !== undefined) data.name = normalizeTitle(data.name)

  const writeId = newWriteId()
  const start = () => {
    const batch = writeBatch(db)
    batch.update(workoutDocRef, { ...data, writeId })
    const oldName = normalizeTitle(currWorkoutData.name)
    if (data.name && data.name !== oldName) {
      addTitlesWrite(
        batch,
        userDataRef,
        addTitles(addTitles({}, [data.name], 1), [oldName], -1),
        {}
      )
    }
    return batch.commit()
  }
  await saveWrites(
    [{ start, journal: { writeId, path: workoutDocRef.path, kind: 'set' } }],
    { label: 'Title' }
  )
}

export const getCurrentWorkoutData = async () => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)

      const result = await getDoc(userDataRef)
      const data = result.data()?.currentWorkout as CurrentWorkoutType
      return data
    } catch (error) {
      showError(error)
    }
  }
}

// The draft form autosaves here. saveWrites keeps an offline save from
// holding up the form reset after "Add workout".
export const updateCurrentWorkout = async (
  workoutTitle: string,
  exercises: { id: string; text: string }[]
) => {
  const uid = auth?.currentUser?.uid
  if (uid) {
    try {
      const userDataRef = doc(db, 'usersData', uid)

      const currWorkoutData = { workoutTitle, exercises }

      // The draft isn't journaled: the next autosave replaces it anyway.
      await saveWrites(
        [
          {
            start: () =>
              setDoc(
                userDataRef,
                { currentWorkout: currWorkoutData },
                { merge: true }
              ),
          },
        ],
        { label: 'Draft' }
      )
    } catch (error) {
      showError(error)
    }
  }
}
