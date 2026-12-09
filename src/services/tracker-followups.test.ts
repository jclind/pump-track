import { describe, it, expect, vi, beforeEach } from 'vitest'
import { addWorkout } from './tracker'

const mocks = vi.hoisted(() => ({
  auth: { currentUser: { uid: 'curr-uid' } as { uid: string } | null },
  // One entry per totals call, settled by the test.
  calls: [] as { resolve: () => void; reject: (e: Error) => void }[],
}))

vi.mock('./firestore', () => ({
  auth: mocks.auth,
  db: {},
  firebaseFunctions: {},
}))
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  collection: () => ({}),
  runTransaction: async () => {},
  writeBatch: () => ({ set: () => {}, delete: () => {}, commit: async () => {} }),
}))
vi.mock('./auth', () => ({ updateUserActivity: async () => {} }))
vi.mock('firebase/functions', () => ({
  httpsCallable: () => () =>
    new Promise<void>((resolve, reject) => {
      mocks.calls.push({ resolve, reject })
    }),
}))

const add = () => addWorkout('push', [{ id: 'a', text: 'bench 100 5' }])
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('what runs after a save', () => {
  beforeEach(async () => {
    mocks.calls.forEach(call => call.resolve())
    mocks.auth.currentUser = { uid: 'curr-uid' }
    await settle()
    mocks.calls.length = 0
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('does not hold up the save', async () => {
    expect(await add()).toMatchObject({ name: 'push' })
    await settle()
    expect(mocks.calls).toHaveLength(1)
  })

  it('runs one at a time, and carries on past a failure', async () => {
    await add()
    await add()
    await settle()
    expect(mocks.calls).toHaveLength(1)

    mocks.calls[0].reject(new Error('cold'))
    await settle()
    expect(mocks.calls).toHaveLength(2)
  })

  it('is dropped if the user has changed by the time it runs', async () => {
    await add()
    await add()
    await settle()
    mocks.auth.currentUser = { uid: 'someone-else' }
    mocks.calls[0].resolve()
    await settle()
    expect(mocks.calls).toHaveLength(1)
  })
})
