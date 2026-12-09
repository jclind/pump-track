import { describe, it, expect, vi } from 'vitest'
import { addWorkout } from './tracker'

const mocks = vi.hoisted(() => ({
  runTransaction: vi.fn(async () => {}),
  totalsCall: vi.fn(() => new Promise<void>(() => {})),
}))

vi.mock('./firestore', () => ({
  auth: { currentUser: { uid: 'curr-uid' } },
  db: {},
  firebaseFunctions: {},
}))
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  collection: () => ({}),
  runTransaction: mocks.runTransaction,
  writeBatch: () => ({ set: () => {}, commit: async () => {} }),
}))
vi.mock('./auth', () => ({ updateUserActivity: async () => {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => mocks.totalsCall }))

describe('addWorkout', () => {
  it('saves the titles but does not wait for the totals call', async () => {
    const saved = await addWorkout('push', [{ id: 'a', text: 'bench 100 5' }])
    expect(saved).toMatchObject({ name: 'push' })
    expect(mocks.totalsCall).toHaveBeenCalledTimes(1)
    // The workout's title and its exercises' titles.
    expect(mocks.runTransaction).toHaveBeenCalledTimes(2)
  })
})
