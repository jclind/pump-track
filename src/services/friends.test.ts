import { describe, it, expect, vi, beforeEach } from 'vitest'

// The client half of the friend flows (backend overhaul plan, PR row 11).
// firebase/firestore is mocked: writes are recorded, and each onSnapshot
// call keeps its callbacks so a test can push snapshots by hand.
const h = vi.hoisted(() => ({
  writes: [] as { op: string; path: string; data?: Record<string, unknown> }[],
  listeners: [] as {
    uid: string
    next: (snap: unknown) => void
    error: (e: unknown) => void
    stopped: boolean
  }[],
  authCallback: null as null | ((user: { uid: string } | null) => void),
  currentUser: { uid: 'me' } as { uid: string } | null,
  failNext: null as null | { op: string; error: unknown },
  profiles: {} as Record<string, Record<string, unknown>>,
  profileReads: 0,
  lookupFails: false,
  pages: [] as { id: string; data: Record<string, unknown> }[][],
  serverPairs: new Set<string>(),
  serverPair: undefined as undefined | Record<string, unknown>,
  offline: false,
  queried: [] as string[],
}))

vi.mock('./firestore', () => ({
  auth: {
    get currentUser() {
      return h.currentUser
    },
  },
  db: {},
}))
vi.mock('./auth', () => ({
  getUIDFromUsername: async (username: string) =>
    h.lookupFails ? undefined : username === 'ghost' ? null : `uid-${username}`,
}))
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (_auth: unknown, cb: (u: unknown) => void) => {
    h.authCallback = cb
    return () => {
      h.authCallback = null
    }
  },
}))
vi.mock('firebase/firestore', () => {
  const fail = (op: string) => {
    if (h.failNext?.op === op) {
      const { error } = h.failNext
      h.failNext = null
      throw error
    }
  }
  class Timestamp {
    constructor(private ms: number) {}
    toMillis() {
      return this.ms
    }
  }
  return {
    Timestamp,
    collection: (_db: unknown, name: string) => ({ name }),
    doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
    where: (_f: string, _op: string, value: string) => ({ value }),
    query: (base: object, ...parts: object[]) => ({ ...base, parts }),
    documentId: () => '__name__',
    orderBy: () => ({}),
    limit: () => ({}),
    startAfter: () => ({}),
    serverTimestamp: () => 'SERVER_TIME',
    setDoc: async (ref: { path: string }, data: Record<string, unknown>) => {
      fail('set')
      h.writes.push({ op: 'set', path: ref.path, data })
    },
    updateDoc: async (ref: { path: string }, data: Record<string, unknown>) => {
      fail('update')
      h.writes.push({ op: 'update', path: ref.path, data })
    },
    waitForPendingWrites: async () => {},
    runTransaction: async (
      _db: unknown,
      run: (tx: unknown) => Promise<void>
    ) => {
      fail('transaction')
      await run({
        get: async () => ({ data: () => h.serverPair }),
        delete: (ref: { path: string }) =>
          h.writes.push({ op: 'delete', path: ref.path }),
      })
    },
    deleteDoc: async (ref: { path: string }) => {
      fail('delete')
      h.writes.push({ op: 'delete', path: ref.path })
    },
    getDoc: async (ref: { path: string }) => {
      h.profileReads++
      fail('getDoc')
      const data = h.profiles[ref.path.split('/')[1]]
      return { exists: () => !!data, data: () => data }
    },
    getDocFromServer: async (ref: { path: string }) => {
      fail('serverGet')
      const exists = h.serverPairs.has(ref.path.split('/')[1])
      return { exists: () => exists, data: () => (exists ? {} : undefined) }
    },
    getDocs: async (q: { parts: { value?: string }[] }) => {
      h.queried.push(...q.parts.flatMap(p => p.value ?? []))
      const page = h.pages.shift() ?? []
      return {
        docs: page.map(d => ({ id: d.id, data: () => d.data })),
        empty: page.length === 0,
        metadata: { fromCache: h.offline },
      }
    },
    onSnapshot: (
      q: { parts: { value: string }[] },
      next: (s: unknown) => void,
      error: (e: unknown) => void
    ) => {
      const entry = { uid: q.parts[0].value, next, error, stopped: false }
      h.listeners.push(entry)
      return () => {
        entry.stopped = true
      }
    },
  }
})

import {
  FRIEND_CHANGED,
  OFFLINE,
  OFFLINE_CANCEL,
  OFFLINE_READ,
  SAVE_FAILED,
  acceptFriendRequestFrom,
  cancelFriendRequest,
  combineWithProfiles,
  deleteFriendship,
  getFriendshipsState,
  getNumberOfFriends,
  getSuggestedFriends,
  pairOf,
  resetFriendshipsStore,
  searchPeople,
  sendFriendRequestTo,
  setFriendshipsUser,
  subscribeFriendships,
  useFriendList,
  useFriendship,
} from './friends'
import { act, renderHook, waitFor } from '@testing-library/react'

type Pair = {
  users: string[]
  requester: string
  recipient: string
  status: 'pending' | 'accepted'
  createdAt?: number
}
const pair = (
  requester: string,
  recipient: string,
  status: Pair['status'] = 'pending',
  createdAt = 1
) => ({
  id: pairOf(requester, recipient),
  data: {
    users: pairOf(requester, recipient).split('_'),
    requester,
    recipient,
    status,
    createdAt,
  },
})
const snapshot = (pairs: ReturnType<typeof pair>[]) => ({
  docs: pairs.map(p => ({ id: p.id, data: () => p.data })),
})
const live = () => h.listeners.filter(l => !l.stopped)
const push = (pairs: ReturnType<typeof pair>[]) =>
  live().forEach(l => l.next(snapshot(pairs)))
const coded = (code: string) =>
  Object.assign(new Error(code), { code: `firestore/${code}` })

beforeEach(() => {
  resetFriendshipsStore()
  h.writes.length = 0
  h.listeners.length = 0
  h.authCallback = null
  h.currentUser = { uid: 'me' }
  h.failNext = null
  h.lookupFails = false
  h.profiles = {}
  h.profileReads = 0
  h.pages = []
  h.serverPairs = new Set()
  h.offline = false
})

describe('pairOf', () => {
  it('sorts the two uids and joins them with _', () => {
    expect(pairOf('b', 'a')).toBe('a_b')
    expect(pairOf('a', 'b')).toBe('a_b')
  })
})

describe('writes', () => {
  it('send request writes one pending pair doc with a writeId', async () => {
    await sendFriendRequestTo('uid-sam')
    expect(h.writes).toHaveLength(1)
    const w = h.writes[0]
    expect(w.op).toBe('set')
    expect(w.path).toBe(`friendships/${pairOf('me', 'uid-sam')}`)
    expect(w.data).toMatchObject({
      users: ['me', 'uid-sam'],
      requester: 'me',
      recipient: 'uid-sam',
      status: 'pending',
      createdAt: 'SERVER_TIME',
    })
    expect(w.data?.writeId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('accept updates status, acceptedAt, and writeId only', async () => {
    await acceptFriendRequestFrom('uid-sam')
    expect(h.writes[0].op).toBe('update')
    expect(Object.keys(h.writes[0].data ?? {}).sort()).toEqual([
      'acceptedAt',
      'status',
      'writeId',
    ])
    expect(h.writes[0].data?.status).toBe('accepted')
  })

  it('decline and remove both delete the pair doc', async () => {
    await deleteFriendship('uid-sam')
    expect(h.writes.map(w => `${w.op} ${w.path}`)).toEqual([
      `delete friendships/${pairOf('me', 'uid-sam')}`,
    ])
  })

  it('refuses a request to yourself without writing', async () => {
    await expect(sendFriendRequestTo('me')).rejects.toThrow(/find that user/)
    expect(h.writes).toEqual([])
  })

  it('refuses when signed out', async () => {
    h.currentUser = null
    await expect(sendFriendRequestTo('uid-sam')).rejects.toThrow(/signed in/)
    expect(h.writes).toEqual([])
  })

  it('maps permission-denied on send to the changed-on-another-device message', async () => {
    h.failNext = { op: 'set', error: coded('permission-denied') }
    await expect(sendFriendRequestTo('uid-sam')).rejects.toThrow(FRIEND_CHANGED)
  })

  it('maps permission-denied on accept the same way', async () => {
    h.failNext = { op: 'update', error: coded('permission-denied') }
    await expect(acceptFriendRequestFrom('uid-sam')).rejects.toThrow(FRIEND_CHANGED)
  })

  it('maps unavailable to the offline message', async () => {
    h.failNext = { op: 'set', error: coded('unavailable') }
    await expect(sendFriendRequestTo('uid-sam')).rejects.toThrow(OFFLINE)
  })
})

describe('cancelling a request', () => {
  const path = `friendships/${pairOf('me', 'uid-sam')}`

  it('deletes one still pending', async () => {
    h.serverPair = { status: 'pending', requester: 'me' }
    await cancelFriendRequest('uid-sam')
    expect(h.writes).toEqual([{ op: 'delete', path }])
  })

  it.each([
    ['they accepted', { status: 'accepted', requester: 'me' }],
    ['it became their request to you', { status: 'pending', requester: 'uid-sam' }],
  ])('deletes nothing once %s', async (_, pair) => {
    h.serverPair = pair
    await expect(cancelFriendRequest('uid-sam')).rejects.toThrow(FRIEND_CHANGED)
    expect(h.writes).toEqual([])
  })

  it('counts as done when the request is already gone', async () => {
    h.serverPair = undefined
    await cancelFriendRequest('uid-sam')
    expect(h.writes).toEqual([])
  })

  it('needs a signal', async () => {
    h.serverPair = { status: 'pending', requester: 'me' }
    h.failNext = { op: 'transaction', error: coded('unavailable') }
    await expect(cancelFriendRequest('uid-sam')).rejects.toThrow(OFFLINE_CANCEL)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await expect(cancelFriendRequest('uid-sam')).rejects.toThrow(OFFLINE_CANCEL)
    vi.restoreAllMocks()
    expect(h.writes).toEqual([])
  })
})

describe('delete of a gone pair', () => {
  // The local cache drops the pair before a refused delete rejects, so the
  // listener never shows it here. Only the server read decides.
  it('throws when refused and the server still has the pair', async () => {
    setFriendshipsUser('me')
    push([])
    h.serverPairs.add(pairOf('me', 'uid-sam'))
    h.failNext = { op: 'delete', error: coded('permission-denied') }
    await expect(deleteFriendship('uid-sam')).rejects.toThrow(SAVE_FAILED)
  })

  it('counts as done when refused and the server has no pair', async () => {
    setFriendshipsUser('me')
    push([])
    h.failNext = { op: 'delete', error: coded('permission-denied') }
    await expect(deleteFriendship('uid-sam')).resolves.toBeUndefined()
  })

  it('throws when refused and the server read fails', async () => {
    setFriendshipsUser('me')
    push([])
    h.failNext = { op: 'delete', error: coded('permission-denied') }
    const removing = deleteFriendship('uid-sam')
    h.failNext = { op: 'serverGet', error: coded('unavailable') }
    await expect(removing).rejects.toThrow(SAVE_FAILED)
  })
})

describe('listener store', () => {
  it('splits one snapshot into friends, incoming, and outgoing', () => {
    setFriendshipsUser('me')
    push([
      pair('me', 'a', 'accepted'),
      pair('b', 'me'),
      pair('me', 'c'),
      pair('d', 'me', 'accepted'),
    ])
    const s = getFriendshipsState()
    expect(s.ready).toBe(true)
    expect(s.friends.map(p => p.other).sort()).toEqual(['a', 'd'])
    expect(s.incoming.map(p => p.other)).toEqual(['b'])
    expect(s.outgoing.map(p => p.other)).toEqual(['c'])
  })

  it('follows sign-in, sign-out, and a user switch from auth', () => {
    subscribeFriendships(() => {})
    h.authCallback?.({ uid: 'me' })
    expect(live().map(l => l.uid)).toEqual(['me'])
    push([pair('me', 'a', 'accepted')])
    expect(getFriendshipsState().friends).toHaveLength(1)

    h.authCallback?.(null)
    expect(live()).toEqual([])
    expect(getFriendshipsState().friends).toEqual([])
    expect(getFriendshipsState().uid).toBeNull()

    h.authCallback?.({ uid: 'other' })
    expect(live().map(l => l.uid)).toEqual(['other'])
  })

  it("never shows one user's pairs to the next user", () => {
    setFriendshipsUser('me')
    const old = h.listeners[0]
    push([pair('me', 'a', 'accepted')])
    setFriendshipsUser('other')
    expect(old.stopped).toBe(true)
    expect(getFriendshipsState().friends).toEqual([])
    expect(getFriendshipsState().ready).toBe(false)
    // A late snapshot from the dropped listener changes nothing.
    old.next(snapshot([pair('me', 'a', 'accepted')]))
    expect(getFriendshipsState().friends).toEqual([])
    expect(getFriendshipsState().uid).toBe('other')
  })

  it('drops cached profiles on a user switch', async () => {
    h.profiles = { a: { username: 'alex' } }
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted')])
    await combineWithProfiles(getFriendshipsState().friends)
    await combineWithProfiles(getFriendshipsState().friends)
    expect(h.profileReads).toBe(1)
    setFriendshipsUser('other')
    await combineWithProfiles([
      {
        pairId: 'a_other',
        other: 'a',
        status: 'accepted',
        requester: 'a',
        recipient: 'other',
        date: 1,
      },
    ])
    expect(h.profileReads).toBe(2)
  })

  it('reports a listener error as a message', () => {
    setFriendshipsUser('me')
    h.listeners[0].error(coded('unavailable'))
    expect(getFriendshipsState().error).toBe(OFFLINE_READ)
  })

  it('restarts a failed listener on the next subscribe and keeps the lists', () => {
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted')])
    h.listeners[0].error(coded('unavailable'))
    expect(live()).toHaveLength(1) // the mock doesn't stop it; Firestore does
    h.listeners[0].stopped = true
    subscribeFriendships(() => {})
    expect(live().map(l => l.uid)).toEqual(['me'])
    expect(getFriendshipsState().friends.map(p => p.other)).toEqual(['a'])
    push([pair('me', 'a', 'accepted'), pair('me', 'b', 'accepted')])
    expect(getFriendshipsState().friends).toHaveLength(2)
    expect(getFriendshipsState().error).toBeNull()
  })

  it('restarts a failed listener when the same user is set again', () => {
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted')])
    h.listeners[0].error(coded('unavailable'))
    h.listeners[0].stopped = true
    setFriendshipsUser('me')
    expect(live().map(l => l.uid)).toEqual(['me'])
    expect(getFriendshipsState().friends.map(p => p.other)).toEqual(['a'])
  })

  it('useFriendList stays null with the error when the first snapshot fails', async () => {
    setFriendshipsUser('me')
    const { result } = renderHook(() => useFriendList('friends'))
    act(() => h.listeners[0].error(coded('unavailable')))
    await act(async () => {})
    expect(result.current).toEqual({
      list: null,
      loading: false,
      error: OFFLINE_READ,
    })
  })

  it('useFriendList waits for sign-in rather than showing nobody', async () => {
    const { result } = renderHook(() => useFriendList('incoming'))
    await act(async () => {})
    expect(result.current.list).toBeNull()
  })

  it('useFriendship is unknown when the first snapshot fails', async () => {
    setFriendshipsUser('me')
    const { result } = renderHook(() => useFriendship('sam'))
    await act(async () => {})
    act(() => h.listeners[0].error(coded('unavailable')))
    expect(result.current).toBeNull()
  })

  it('useFriendList keeps the shown list when a later error comes', async () => {
    h.profiles = { a: { username: 'alex' } }
    setFriendshipsUser('me')
    const { result } = renderHook(() => useFriendList('friends'))
    act(() => push([pair('me', 'a', 'accepted')]))
    await waitFor(() => expect(result.current.list).toHaveLength(1))
    act(() => h.listeners[0].error(coded('unavailable')))
    await act(async () => {})
    expect(result.current.list).toHaveLength(1)
    expect(result.current.error).toBe(OFFLINE_READ)
  })

  it('useFriendList loads again when the signal returns', async () => {
    setFriendshipsUser('me')
    h.failNext = { op: 'getDoc', error: coded('unavailable') }
    h.profiles = { a: { username: 'alex' } }
    const { result } = renderHook(() => useFriendList('friends'))
    act(() => push([pair('me', 'a', 'accepted')]))
    await waitFor(() => expect(result.current.error).toBe(OFFLINE_READ))
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(result.current.list).toHaveLength(1))
    expect(result.current.error).toBeNull()
  })

  it('a healthy listener is not restarted by a subscribe', () => {
    setFriendshipsUser('me')
    subscribeFriendships(() => {})
    expect(h.listeners).toHaveLength(1)
  })
})

describe('reads', () => {
  it('friendship status follows the listener without a refresh', async () => {
    setFriendshipsUser('me')
    const { result, rerender } = renderHook(
      ({ name }) => useFriendship(name),
      { initialProps: { name: 'kim' as string | null } }
    )
    expect(result.current).toBeNull()
    act(() => push([pair('me', 'uid-kim')]))
    await waitFor(() => expect(result.current?.status).toBe('outgoing'))
    // Kim accepts on another device.
    act(() => push([pair('me', 'uid-kim', 'accepted')]))
    expect(result.current?.status).toBe('friends')
    act(() => push([pair('uid-kim', 'me')]))
    expect(result.current?.status).toBe('incoming')
    act(() => push([]))
    expect(result.current?.status).toBe('not_friends')
    // Another profile never shows the last one's status.
    rerender({ name: 'ghost' })
    expect(result.current).toBeNull()
    rerender({ name: null })
    expect(result.current).toBeNull()
  })

  it('a status lookup that failed offline runs again online', async () => {
    setFriendshipsUser('me')
    push([pair('uid-kim', 'me')])
    h.lookupFails = true
    const { result } = renderHook(() => useFriendship('kim'))
    await act(async () => {})
    expect(result.current).toBeNull()
    h.lookupFails = false
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(result.current?.status).toBe('incoming'))
  })

  it("another user's friend count is their profile's numFriends", async () => {
    h.profiles = { 'uid-sam': { username: 'sam', numFriends: 7 } }
    expect(await getNumberOfFriends('sam')).toBe(7)
  })

  it("another user's friend count skips the profile cache", async () => {
    h.profiles = { 'uid-sam': { username: 'sam', numFriends: 7 } }
    setFriendshipsUser('me')
    await combineWithProfiles([
      {
        pairId: 'me_uid-sam',
        other: 'uid-sam',
        status: 'accepted',
        requester: 'me',
        recipient: 'uid-sam',
        date: 1,
      },
    ])
    h.profiles = { 'uid-sam': { username: 'sam', numFriends: 8 } }
    expect(await getNumberOfFriends('sam')).toBe(8)
  })

  it('own friend count comes from the listener', async () => {
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted'), pair('b', 'me')])
    expect(await getNumberOfFriends()).toBe(1)
  })

  it('suggestions skip self and anyone already in a pair', async () => {
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted'), pair('b', 'me')])
    h.pages = [
      [
        { id: 'me', data: { username: 'me' } },
        { id: 'a', data: { username: 'a' } },
        { id: 'b', data: { username: 'b' } },
        { id: 'c', data: { username: 'c' } },
      ],
    ]
    const res = await getSuggestedFriends()
    expect(res?.map(p => p.username)).toEqual(['c'])
  })

  it('search finds people by username or name, once each, minus yourself', async () => {
    h.profiles = {
      a: { username: 'liftking', displayName: 'Alex Tester' },
      b: { username: 'alexb', displayName: 'Bo' },
      c: { username: 'zed', displayName: 'Alex Cole' },
      me: { username: 'alexme2', displayName: 'Alex Me' },
    }
    h.pages = [
      [
        // An old name and the sign-up name of one person.
        { id: 'alextester', data: { uid: 'a' } },
        { id: 'alextester1', data: { uid: 'a' } },
        { id: 'alexb', data: { uid: 'b' } },
        { id: 'alexme2', data: { uid: 'me' } },
        { id: 'alexgone3', data: { uid: 'no-profile' } },
      ],
      [
        { id: 'c', data: {} },
        { id: 'a', data: {} },
        { id: 'me', data: {} },
      ],
    ]
    h.queried = []
    const res = await searchPeople('alex ')
    expect(h.queried).toEqual(['alex', 'alex\uf8ff', 'Alex', 'Alex\uf8ff'])
    expect(res.map(p => p.username).sort()).toEqual(['alexb', 'liftking', 'zed'])
  })

  it('search shows the username someone changed to while the app was open', async () => {
    h.profiles = { a: { username: 'sam', displayName: 'Sam' } }
    h.pages = [[{ id: 'sam', data: { uid: 'a' } }]]
    expect((await searchPeople('@sam'))[0].username).toBe('sam')
    h.profiles = { a: { username: 'liftking', displayName: 'Sam' } }
    h.pages = [[{ id: 'liftking', data: { uid: 'a' } }]]
    expect((await searchPeople('@liftking'))[0].username).toBe('liftking')
  })

  it('search capitalizes a name the way Google writes it', async () => {
    h.queried = []
    await searchPeople("sam o'brien-lee")
    expect(h.queried).toContain("Sam O'brien-Lee")
    h.queried = []
    await searchPeople('李小')
    expect(h.queried).toEqual(['李小', '李小\uf8ff'])
  })

  it('search with an @ looks at usernames only', async () => {
    h.queried = []
    await searchPeople('@Alex')
    expect(h.queried).toEqual(['alex', 'alex\uf8ff'])
  })

  it('search with nothing a name can hold reads nothing', async () => {
    h.pages = [[{ id: 'a', data: { uid: 'a' } }]]
    expect(await searchPeople('!!')).toEqual([])
    expect(h.pages).toHaveLength(1)
  })

  it("search says so when there's no signal", async () => {
    h.offline = true
    await expect(searchPeople('alex')).rejects.toThrow(OFFLINE_READ)

    // Your own name is in the cache, and it isn't an answer.
    h.pages = [[{ id: 'alexme2', data: { uid: 'me' } }]]
    await expect(searchPeople('alex')).rejects.toThrow(OFFLINE_READ)
  })

  it('combines pairs with profiles and drops a pair with no profile', async () => {
    h.profiles = { a: { username: 'alex', displayName: 'Alex' } }
    setFriendshipsUser('me')
    push([pair('me', 'a', 'accepted', 5), pair('me', 'gone', 'accepted')])
    const res = await combineWithProfiles(getFriendshipsState().friends)
    expect(res).toEqual([
      expect.objectContaining({
        friendUID: 'a',
        friendUsername: 'alex',
        displayName: 'Alex',
        date: 5,
      }),
    ])
  })
})
