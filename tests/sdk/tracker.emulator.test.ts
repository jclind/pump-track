import { describe, it, expect, vi, beforeAll } from 'vitest'
import {
  disableNetwork,
  enableNetwork,
  waitForPendingWrites,
  getDoc,
  getDocs,
  collection,
  doc,
} from 'firebase/firestore'
import { signInAnonymously } from 'firebase/auth'
import { auth, db } from '../../src/services/firestore'
import {
  addWorkout,
  deleteWorkout,
  updateExercise,
} from '../../src/services/tracker'
import { parseExercise } from '../../src/util/parseExercise'
import { WorkoutDataType } from '../../src/types'

// The real tracker.ts and the real SDK against the emulators. Only the
// activity ping and the toasts are stubbed.
vi.mock('../../src/services/auth', () => ({
  updateUserActivity: async () => {},
}))
vi.mock('react-hot-toast', () => ({
  default: { error: vi.fn(), promise: vi.fn() },
}))

let uid = ''
beforeAll(async () => {
  const cred = await signInAnonymously(auth)
  uid = cred.user.uid
})

const serverDoc = async (path: string) => {
  const snap = await getDoc(doc(db, path))
  return snap.exists() ? snap.data() : undefined
}

describe('tracker.ts offline against the emulator', () => {
  it('queues add, edit, and delete offline and lands them on reconnect', async () => {
    await disableNetwork(db)
    let kept: WorkoutDataType | undefined
    try {
      kept = await addWorkout('push', [
        { id: 'sdk-e1', text: 'db. press 50 10' },
        { id: 'sdk-e2', text: 'bench 135 5' },
      ])
      const gone = await addWorkout('pull', [
        { id: 'sdk-e3', text: 'row 100 8' },
      ])
      expect(kept).toBeTruthy()
      expect(gone).toBeTruthy()

      await updateExercise(kept!, parseExercise('squat 185 5', 'sdk-e2'))
      await deleteWorkout(gone!.id)
    } finally {
      await enableNetwork(db)
    }
    await waitForPendingWrites(db)

    const workouts = await getDocs(
      collection(db, 'usersData', uid, 'workouts')
    )
    expect(workouts.docs.map(d => d.id)).toEqual([kept!.id])
    const stored = workouts.docs[0].data() as WorkoutDataType
    expect(stored.exercises.map(e => e.originalString)).toEqual([
      'db. press 50 10',
      'squat 185 5',
    ])

    const exercises = await getDocs(
      collection(db, 'usersData', uid, 'exercises')
    )
    expect(exercises.docs.map(d => d.data().name).sort()).toEqual([
      'db. press',
      'squat',
    ])

    const user = await serverDoc(`usersData/${uid}`)
    expect(user?.workoutTitles).toEqual({ push: 1, pull: 0 })
    expect(user?.exerciseTitles).toEqual({
      'db. press': 1,
      bench: 0,
      squat: 1,
      row: 0,
    })
  })
})
