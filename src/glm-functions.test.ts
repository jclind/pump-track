import { describe, it, expect, vi, beforeEach } from 'vitest'

// The functions module calls initializeApp() and getFirestore() at import
// time, so the fake store has to exist before the import runs.
const h = vi.hoisted(() => {
  const INCREMENT = '__firebase_increment__'

  const applyValue = (current: unknown, value: any) => {
    if (
      value &&
      typeof value === 'object' &&
      (value as any)[INCREMENT] !== undefined
    ) {
      return (typeof current === 'number' ? current : 0) + value[INCREMENT]
    }
    return value
  }
  const applyData = (current: any, incoming: Record<string, unknown>) => {
    const result = { ...current }
    for (const [key, value] of Object.entries(incoming)) {
      result[key] = applyValue(result[key], value)
    }
    return result
  }

  const notFound = () => Object.assign(new Error('NOT_FOUND'), { code: 5 })

  const createFakeFirestore = () => {
    const docs = new Map<string, any>()
    const snapshot = (path: string): any => ({
      id: path.split('/').pop(),
      ref: docObj(path),
      // firebase-admin exposes exists as a boolean property, not a method
      exists: docs.has(path),
      data: () => docs.get(path),
    })
    const doc = (path: string): any => {
      h.touches++
      return docObj(path)
    }
    const docObj = (path: string): any => ({
      path,
      id: path.split('/').pop(),
      get: async () => snapshot(path),
      set: async (data: any, options?: { merge?: boolean }) => {
        const current = options?.merge ? docs.get(path) : undefined
        docs.set(path, applyData(current ?? {}, data))
      },
      // Like firebase-admin, update fails on a missing doc.
      update: async (data: any) => {
        if (!docs.has(path)) throw notFound()
        docs.set(path, applyData(docs.get(path), data))
      },
      delete: async () => {
        docs.delete(path)
      },
    })
    type Filter = { field: string; op: string; value: unknown }
    const query = (
      path: string,
      filters: Filter[] = [],
      order?: { field: string; dir: string },
      max?: number,
      after?: any
    ): any => ({
      where: (field: string, op: string, value: unknown) =>
        query(path, [...filters, { field, op, value }], order, max, after),
      orderBy: (field: string, dir = 'asc') =>
        query(path, filters, { field, dir }, max, after),
      limit: (n: number) => query(path, filters, order, n, after),
      startAfter: (snap: any) => query(path, filters, order, max, snap),
      get: async () => {
        let paths = [...docs.keys()].filter(
          docPath =>
            docPath.startsWith(`${path}/`) &&
            !docPath.slice(path.length + 1).includes('/')
        )
        for (const { field, op, value } of filters) {
          paths = paths.filter(docPath => {
            const v = docs.get(docPath)?.[field]
            return op === '>' ? v > (value as any) : v === value
          })
        }
        if (order) {
          const sign = order.dir === 'desc' ? -1 : 1
          paths.sort(
            (a, b) =>
              sign * (docs.get(a)[order.field] - docs.get(b)[order.field])
          )
        }
        if (after) paths = paths.slice(paths.indexOf(after.ref.path) + 1)
        if (max !== undefined) paths = paths.slice(0, max)
        h.reads += paths.length
        const result = paths.map(snapshot)
        return { empty: result.length === 0, docs: result }
      },
    })
    const collection = (path: string) => {
      h.touches++
      return collectionObj(path)
    }
    const collectionObj = (path: string) => ({
      ...query(path),
      add: async (data: any) => {
        const id = `auto-id-${docs.size}`
        docs.set(`${path}/${id}`, data)
        return { id }
      },
      doc: (id: string) => doc(`${path}/${id}`),
    })
    const getAll = async (...refs: any[]) => {
      h.getAllCalls++
      h.reads += refs.length
      return Promise.all(refs.map(ref => ref.get()))
    }
    // Queues writes and applies them on commit, so a failed check part way
    // through leaves nothing written.
    const writer = () => {
      const ops: (() => Promise<void>)[] = []
      return {
        ops,
        set: (ref: any, data: any, options?: any) => {
          ops.push(() => ref.set(data, options))
        },
        update: (ref: any, data: any) => {
          ops.push(() => ref.update(data))
        },
        delete: (ref: any) => {
          ops.push(() => ref.delete())
        },
        commit: async () => {
          for (const op of ops) await op()
        },
      }
    }
    const batch = () => {
      h.touches++
      return writer()
    }
    // Single caller only; it doesn't model contention.
    const runTransaction = async (fn: (transaction: any) => Promise<any>) => {
      h.touches++
      const w = writer()
      const result = await fn({
        get: (refOrQuery: any) => refOrQuery.get(),
        getAll,
        set: w.set,
        update: w.update,
        delete: w.delete,
      })
      await w.commit()
      return result
    }
    return { docs, doc, collection, getAll, batch, runTransaction }
  }

  const h = {
    store: undefined as any,
    INCREMENT,
    reads: 0,
    getAllCalls: 0,
    touches: 0,
    noEmail: new Set<string>(),
  }
  h.store = createFakeFirestore()
  return h
})

// The packages live only in functions/node_modules, so bare specifiers from
// src/ do not resolve. The mocks target the exact files the exports map
// points the functions code at (import condition).
vi.mock(
  '../functions/node_modules/firebase-functions/lib/esm/v1/index.mjs',
  () => ({
    https: {
      // unwrap onCall so the raw handler (data, context) can be invoked
      onCall: (fn: any) => fn,
      HttpsError: class HttpsError extends Error {
        code: string
        constructor(code: string, message: string) {
          super(message)
          this.code = code
        }
      },
    },
  })
)
vi.mock('../functions/node_modules/firebase-admin/lib/esm/app/index.js', () => ({
  initializeApp: vi.fn(),
}))
vi.mock(
  '../functions/node_modules/firebase-admin/lib/esm/auth/index.js',
  () => ({
    getAuth: vi.fn(() => ({
      getUser: async (uid: string) => ({
        uid,
        displayName: `display-${uid}`,
        email: h.noEmail.has(uid) ? undefined : `${uid}@example.com`,
        photoURL: `photo-${uid}`,
      }),
    })),
  })
)
vi.mock(
  '../functions/node_modules/firebase-admin/lib/esm/firestore/index.js',
  () => ({
    getFirestore: () => h.store,
    FieldValue: {
      increment: (n: number) => ({ [h.INCREMENT]: n }),
      serverTimestamp: () => ({ serverTimestamp: true }),
    },
  })
)

import * as functionsIndex from '../functions/src/index'
import {
  REFRESH_MESSAGE,
  acceptFriendRequest as acceptFriendRequestFn,
  addFriend as addFriendFn,
  getFriendshipStatus as getFriendshipStatusFn,
  getSuggestedFriends as getSuggestedFriendsFn,
  getUsersFriendData as getUsersFriendDataFn,
  removeFriend as removeFriendFn,
  removeIncomingRequest as removeIncomingRequestFn,
  removeOutgoingRequest as removeOutgoingRequestFn,
  setUsername as setUsernameFn,
  updateActivity as updateActivityFn,
  updateTotalWorkoutsAndExercises as updateTotalWorkoutsAndExercisesFn,
} from '../functions/src/index'
import { buildFriendEmail } from '../functions/src/email'

// The onCall mock returns the raw (data, context) handler, but the exports
// are typed as deployed HTTPS functions. Retype them for the tests.
type Handler = (data: any, context: any) => Promise<any>
const call = (fn: unknown) => fn as Handler
const getFriendshipStatus = call(getFriendshipStatusFn)
const setUsername = call(setUsernameFn)
const updateActivity = call(updateActivityFn)
const updateTotalWorkoutsAndExercises = call(updateTotalWorkoutsAndExercisesFn)

const CURR = 'curr-uid'
const FRIEND = 'friend-uid'
const PAIR = `${CURR}_${FRIEND}`
const authContext = { auth: { uid: CURR } }
const otherContext = { auth: { uid: 'other-uid' } }

const setDoc = (path: string, data: any) => h.store.doc(path).set(data)
const getDocData = (path: string) => h.store.docs.get(path)
const docExists = (path: string) => h.store.docs.has(path)
const snapshotStore = () =>
  JSON.stringify([...h.store.docs.entries()].sort())

// What a 1.9.2 tab sends to each friend callable.
const pairData = { currUID: CURR, friendUID: FRIEND }
const FRIEND_CALLABLES: [string, unknown, unknown][] = [
  ['addFriend', addFriendFn, { ...pairData, currUsername: 'a', friendUsername: 'b' }],
  [
    'acceptFriendRequest',
    acceptFriendRequestFn,
    { ...pairData, currUsername: 'a', friendUsername: 'b' },
  ],
  ['removeFriend', removeFriendFn, pairData],
  ['removeIncomingRequest', removeIncomingRequestFn, pairData],
  ['removeOutgoingRequest', removeOutgoingRequestFn, pairData],
  ['getSuggestedFriends', getSuggestedFriendsFn, { uid: CURR }],
  [
    'getUsersFriendData',
    getUsersFriendDataFn,
    { usersFriendList: [{ friendUID: FRIEND, friendUsername: 'b', date: 1 }] },
  ],
]

const seedBothModels = () => {
  setDoc(`userProfileData/${CURR}`, { username: 'curr-name', numFriends: 1 })
  setDoc(`userProfileData/${FRIEND}`, { username: 'friend-name', numFriends: 1 })
  setDoc(`userProfileData/${CURR}/friends/${FRIEND}`, { date: 1 })
  setDoc(`userProfileData/${FRIEND}/friends/${CURR}`, { date: 1 })
  setDoc(`friendships/${PAIR}`, {
    users: [CURR, FRIEND],
    requester: CURR,
    recipient: FRIEND,
    status: 'accepted',
  })
}

beforeEach(() => {
  h.store.docs.clear()
  h.noEmail.clear()
  h.reads = 0
  h.getAllCalls = 0
  h.touches = 0
})

describe('friend callables after cutover', () => {
  it('uses the exact refresh message', () => {
    expect(REFRESH_MESSAGE).toBe('PumpTrack was updated. Refresh the page.')
  })

  it.each(FRIEND_CALLABLES)(
    '%s throws failed-precondition with the refresh message',
    async (_name, fn, data) => {
      await expect(call(fn)(data, authContext)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: 'PumpTrack was updated. Refresh the page.',
      })
    }
  )

  it.each(FRIEND_CALLABLES)(
    '%s reads and writes nothing',
    async (_name, fn, data) => {
      seedBothModels()
      const before = snapshotStore()
      h.touches = 0
      h.reads = 0

      await expect(call(fn)(data, authContext)).rejects.toBeTruthy()

      expect(h.touches).toBe(0)
      expect(h.reads).toBe(0)
      expect(snapshotStore()).toBe(before)
    }
  )

  it.each(FRIEND_CALLABLES)(
    '%s gives a signed-out caller the same message',
    async (_name, fn, data) => {
      await expect(call(fn)(data, {})).rejects.toMatchObject({
        code: 'failed-precondition',
        message: REFRESH_MESSAGE,
      })
    }
  )

  it.each(FRIEND_CALLABLES)(
    '%s gives a caller with another uid the same message',
    async (_name, fn, data) => {
      await expect(call(fn)(data, otherContext)).rejects.toMatchObject({
        code: 'failed-precondition',
        message: REFRESH_MESSAGE,
      })
    }
  )
})

describe('getFriendshipStatus', () => {
  const pairDoc = (data: Record<string, unknown>) =>
    setDoc(`friendships/${PAIR}`, { users: [CURR, FRIEND], ...data })

  it('reports friends for an accepted pair', async () => {
    pairDoc({ requester: FRIEND, recipient: CURR, status: 'accepted' })
    expect(await getFriendshipStatus(pairData, authContext)).toBe('friends')
  })

  it('reports friends from the other side too', async () => {
    pairDoc({ requester: CURR, recipient: FRIEND, status: 'accepted' })
    expect(
      await getFriendshipStatus(
        { currUID: FRIEND, friendUID: CURR },
        { auth: { uid: FRIEND } }
      )
    ).toBe('friends')
  })

  it('reports outgoing when the caller sent the pending request', async () => {
    pairDoc({ requester: CURR, recipient: FRIEND, status: 'pending' })
    expect(await getFriendshipStatus(pairData, authContext)).toBe('outgoing')
  })

  it('reports incoming when the friend sent the pending request', async () => {
    pairDoc({ requester: FRIEND, recipient: CURR, status: 'pending' })
    expect(await getFriendshipStatus(pairData, authContext)).toBe('incoming')
  })

  it('reports not_friends when there is no pair doc', async () => {
    expect(await getFriendshipStatus(pairData, authContext)).toBe('not_friends')
  })

  it('ignores the old friends and request subcollections', async () => {
    setDoc(`userProfileData/${CURR}/friends/${FRIEND}`, {})
    setDoc(`userProfileData/${CURR}/outgoingFriendRequests/${FRIEND}`, {})
    setDoc(`userProfileData/${CURR}/incomingFriendRequests/${FRIEND}`, {})
    expect(await getFriendshipStatus(pairData, authContext)).toBe('not_friends')
  })

  it('reports not_friends for a status it does not know', async () => {
    pairDoc({ requester: CURR, recipient: FRIEND, status: 'blocked' })
    expect(await getFriendshipStatus(pairData, authContext)).toBe('not_friends')
  })

  it('finds the pair doc whichever uid sorts first', async () => {
    setDoc('friendships/a-uid_z-uid', {
      users: ['a-uid', 'z-uid'],
      requester: 'a-uid',
      recipient: 'z-uid',
      status: 'pending',
    })
    expect(
      await getFriendshipStatus(
        { currUID: 'z-uid', friendUID: 'a-uid' },
        { auth: { uid: 'z-uid' } }
      )
    ).toBe('incoming')
  })

  it('writes nothing', async () => {
    seedBothModels()
    const before = snapshotStore()
    await getFriendshipStatus(pairData, authContext)
    expect(snapshotStore()).toBe(before)
  })

  it('rejects when the uids are missing', async () => {
    await expect(
      getFriendshipStatus({ currUID: CURR }, authContext)
    ).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('rejects a uid with a slash', async () => {
    await expect(
      getFriendshipStatus({ currUID: CURR, friendUID: 'a/b' }, authContext)
    ).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('rejects a uid that is not the caller', async () => {
    await expect(
      getFriendshipStatus(pairData, otherContext)
    ).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('rejects a signed-out caller', async () => {
    await expect(getFriendshipStatus(pairData, {})).rejects.toMatchObject({
      code: 'unauthenticated',
    })
  })
})

describe('updateActivity', () => {
  it('writes lastActive and lastActiveAt', async () => {
    setDoc(`userProfileData/${CURR}`, { lastActive: 1 })

    await updateActivity({ uid: CURR }, authContext)

    const data = getDocData(`userProfileData/${CURR}`)
    expect(data.lastActive).toBeGreaterThan(1)
    expect(data.lastActiveAt).toEqual({ serverTimestamp: true })
  })

  it('keeps the other profile fields', async () => {
    setDoc(`userProfileData/${CURR}`, { lastActive: 1, username: 'curr-name' })
    await updateActivity({ uid: CURR }, authContext)
    expect(getDocData(`userProfileData/${CURR}`).username).toBe('curr-name')
  })

  it('does not throw or create a profile when there is none', async () => {
    await updateActivity({ uid: CURR }, authContext)
    expect(docExists(`userProfileData/${CURR}`)).toBe(false)
  })

  it('rejects a uid that is not the caller', async () => {
    await expect(
      updateActivity({ uid: CURR }, otherContext)
    ).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('rejects a signed-out caller', async () => {
    await expect(updateActivity({ uid: CURR }, {})).rejects.toMatchObject({
      code: 'unauthenticated',
    })
  })
})

describe('updateTotalWorkoutsAndExercises', () => {
  it('writes nothing to an existing profile', async () => {
    setDoc(`userProfileData/${CURR}`, { totalWorkouts: 3, totalExercises: 9 })
    const before = snapshotStore()

    await updateTotalWorkoutsAndExercises(
      { uid: CURR, numWorkouts: 1, numExercises: 4 },
      authContext
    )

    expect(snapshotStore()).toBe(before)
  })

  it('does not create a profile when there is none', async () => {
    await updateTotalWorkoutsAndExercises(
      { uid: CURR, numWorkouts: 1, numExercises: 4 },
      authContext
    )
    expect(h.store.docs.size).toBe(0)
  })

  it('touches no doc', async () => {
    await updateTotalWorkoutsAndExercises(
      { uid: CURR, numWorkouts: -2, numExercises: 1e9 },
      authContext
    )
    expect(h.touches).toBe(0)
  })

  it('resolves for a signed-out caller, since it does nothing', async () => {
    await expect(
      updateTotalWorkoutsAndExercises({ uid: CURR, numWorkouts: 1 }, {})
    ).resolves.toBeUndefined()
  })
})

describe('setUsername', () => {
  it('claims a free username for a new user', async () => {
    await setUsername({ username: 'new-name' }, authContext)
    expect(getDocData('usernames/new-name')).toEqual({ uid: CURR })
  })

  it('refuses a caller who has a profile and writes nothing', async () => {
    setDoc(`userProfileData/${CURR}`, { username: 'old-name' })
    setDoc('usernames/old-name', { uid: CURR })

    await expect(
      setUsername({ username: 'new-name' }, authContext)
    ).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(docExists('usernames/new-name')).toBe(false)
    expect(getDocData('usernames/old-name')).toEqual({ uid: CURR })
  })

  it('refuses a caller with a profile even when they own no name', async () => {
    setDoc(`userProfileData/${CURR}`, { username: '' })
    await expect(
      setUsername({ username: 'new-name' }, authContext)
    ).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(docExists('usernames/new-name')).toBe(false)
  })

  it('refuses a caller who owns another name and changes nothing', async () => {
    setDoc('usernames/old-name', { uid: CURR })

    await expect(
      setUsername({ username: 'new-name' }, authContext)
    ).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(docExists('usernames/new-name')).toBe(false)
    expect(getDocData('usernames/old-name')).toEqual({ uid: CURR })
  })

  it("succeeds on a retry of the caller's own name", async () => {
    setDoc('usernames/mine', { uid: CURR })
    await setUsername({ username: 'mine' }, authContext)
    expect(getDocData('usernames/mine')).toEqual({ uid: CURR })
    expect(h.store.docs.size).toBe(1)
  })

  it("succeeds on a retry of the caller's own name after the profile exists", async () => {
    setDoc('usernames/mine', { uid: CURR })
    setDoc(`userProfileData/${CURR}`, { username: 'mine' })
    const before = snapshotStore()
    await setUsername({ username: 'mine' }, authContext)
    expect(snapshotStore()).toBe(before)
  })

  it('refuses a username someone else holds and changes nothing', async () => {
    setDoc('usernames/taken', { uid: FRIEND })

    await expect(
      setUsername({ username: 'taken' }, authContext)
    ).rejects.toMatchObject({ code: 'already-exists' })
    expect(getDocData('usernames/taken')).toEqual({ uid: FRIEND })
    expect(h.store.docs.size).toBe(1)
  })

  it("never releases another user's name", async () => {
    setDoc('usernames/someone-else', { uid: FRIEND })
    await setUsername({ username: 'new-name' }, authContext)
    expect(getDocData('usernames/someone-else')).toEqual({ uid: FRIEND })
  })

  it('takes the uid from the sign-in, not the payload', async () => {
    await setUsername({ username: 'new-name', uid: FRIEND }, authContext)
    expect(getDocData('usernames/new-name')).toEqual({ uid: CURR })
  })

  it('rejects a signed-out caller', async () => {
    await expect(
      setUsername({ username: 'new-name' }, {})
    ).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it.each([[''], ['a/b'], ['.'], ['..'], ['__x__'], [42], ['x'.repeat(101)]])(
    'rejects the username %j',
    async username => {
      await expect(
        setUsername({ username }, authContext)
      ).rejects.toMatchObject({ code: 'invalid-argument' })
      expect(h.store.docs.size).toBe(0)
    }
  )
})

describe('exports', () => {
  it('still exports every 1.9.x callable under its v1 name', () => {
    for (const name of [
      'addFriend',
      'acceptFriendRequest',
      'removeFriend',
      'removeIncomingRequest',
      'removeOutgoingRequest',
      'getSuggestedFriends',
      'getUsersFriendData',
      'getFriendshipStatus',
      'setUsername',
      'updateActivity',
      'updateTotalWorkoutsAndExercises',
    ]) {
      expect(functionsIndex).toHaveProperty(name)
    }
  })
})

describe('friend email html', () => {
  it('escapes the username', () => {
    const { html } = buildFriendEmail('request', 'Rec', 'Sender', '<b>x</b>"', '')
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('@&lt;b&gt;x&lt;/b&gt;&quot;')
    expect(html).toContain(
      'href="https://pumptrack.netlify.app/user/%3Cb%3Ex%3C%2Fb%3E%22"'
    )
  })
})
