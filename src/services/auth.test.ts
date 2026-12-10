import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  getUIDFromUsername,
  getUserData,
  getUsername,
  isOwnUsername,
  signupWithGoogle,
  updateUserActivity,
  watchOwnProfile,
} from './auth'
import { auth } from './firestore'
import { signInWithCredential, signInWithPopup, signOut } from 'firebase/auth'
import { doc, getDoc, getDocs, onSnapshot, updateDoc } from 'firebase/firestore'
import toast from 'react-hot-toast'
import { PUMP_TRACK_LS_USERNAME } from './PUMP_TRACK_LS'

// Usernames held in the fake usernames collection, and the uids that have a
// profile doc
const usernames: { id: string; uid: string }[] = []
const profiles = new Set<string>()
// Each committed batch, as the list of doc paths it wrote
const commits: string[][] = []
// Profile data written, in order
const profileWrites: Record<string, unknown>[] = []
// When set, a commit stays pending until the test releases it, like a slow
// network
let holdCommit = false
let releaseCommit = () => {}
// Names someone else claims between the read and the commit
const raced = new Set<string>()
// Runs once at the next commit and makes it fail, like another tab of the
// same user committing its own sign-up first
let otherTab: (() => void) | null = null

const T1 = 'Tue, 10 Nov 2026 19:14:30 GMT'
const T2 = 'Wed, 11 Nov 2026 08:00:00 GMT'
let lastSignInTime = T1

type Ref = { coll: string; id: string }

vi.mock('./firestore', () => ({
  auth: { currentUser: null },
  db: {},
  emulatorsOn: false,
}))
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  signInWithPopup: vi.fn(async (fakeAuth: { currentUser: unknown }) => {
    fakeAuth.currentUser = {
      uid: 'u1',
      displayName: 'Sam Lee',
      email: 'sam@example.com',
      photoURL: '',
      metadata: { creationTime: T1, lastSignInTime },
    }
    return { user: fakeAuth.currentUser }
  }),
  signInWithCredential: vi.fn(),
  signOut: vi.fn(async (fakeAuth: { currentUser: unknown }) => {
    fakeAuth.currentUser = null
  }),
}))
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn((_db: unknown, coll: string, id: string) => ({ coll, id })),
  getDoc: vi.fn(async (ref: Ref) => {
    if (ref.coll === 'usernames') {
      const found = usernames.find(u => u.id === ref.id)
      return { exists: () => !!found, data: () => found }
    }
    const owned = usernames.find(u => u.uid === ref.id)
    return {
      exists: () => profiles.has(ref.id),
      data: () => ({ username: owned?.id ?? 'from-profile' }),
    }
  }),
  // Either the names a uid owns, or which of a list of names exist.
  getDocs: vi.fn(async (q: { op: string; value: string | string[] }) => {
    const docs = usernames.filter(u =>
      q.op === 'in' ? q.value.includes(u.id) : u.uid === q.value
    )
    return { docs, forEach: (cb: (d: { id: string }) => void) => docs.forEach(cb) }
  }),
  documentId: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn((_coll: unknown, filter: unknown) => filter),
  where: vi.fn((_field: unknown, op: string, value: unknown) => ({ op, value })),
  serverTimestamp: vi.fn(() => 'SERVER_TIME'),
  updateDoc: vi.fn(async () => {}),
  writeBatch: vi.fn(() => {
    const writes: [Ref, Record<string, unknown>][] = []
    return {
      set: (ref: Ref, data: Record<string, unknown>) => writes.push([ref, data]),
      commit: async () => {
        if (holdCommit) {
          await new Promise<void>(resolve => (releaseCommit = resolve))
        }
        const name = writes.find(([r]) => r.coll === 'usernames')?.[0].id
        const other = otherTab
        otherTab = null
        other?.()
        if (other || (name && raced.has(name))) {
          throw Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied',
          })
        }
        commits.push(writes.map(([r]) => `${r.coll}/${r.id}`))
        for (const [r, data] of writes) {
          if (r.coll === 'usernames') {
            usernames.push({ id: r.id, uid: data.uid as string })
          } else {
            profiles.add(r.id)
            profileWrites.push(data)
          }
        }
      },
    }
  }),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  vi.clearAllMocks()
  usernames.length = 0
  commits.length = 0
  profileWrites.length = 0
  profiles.clear()
  raced.clear()
  otherTab = null
  holdCommit = false
  lastSignInTime = T1
  localStorage.clear()
  ;(auth as { currentUser: unknown }).currentUser = null
})

describe('getUsername', () => {
  it('waits for a sign-up in progress instead of finding no username', async () => {
    holdCommit = true
    const signup = signupWithGoogle()
    await tick()
    let found: string | undefined
    const lookup = getUsername().then(name => (found = name))
    await tick()
    expect(found).toBeUndefined()

    releaseCommit()
    await signup
    await lookup
    expect(found).toBe('samlee')
  })

  it('reads the name from the own profile, and never caches an empty one', async () => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    expect(await getUsername()).toBe('')
    expect(localStorage.getItem(PUMP_TRACK_LS_USERNAME)).toBeNull()

    usernames.push({ id: 'samlee1', uid: 'u1' })
    profiles.add('u1')
    expect(await getUsername()).toBe('samlee1')
    expect(doc).toHaveBeenCalledWith(expect.anything(), 'userProfileData', 'u1')
    expect(getDocs).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(PUMP_TRACK_LS_USERNAME)!)).toEqual({
      u1: 'samlee1',
    })
  })

  it('treats a corrupt cache entry as a miss', async () => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    usernames.push({ id: 'samlee1', uid: 'u1' })
    profiles.add('u1')
    for (const bad of ['{not json', 'null', '"text"', '{"u1":5}']) {
      localStorage.setItem(PUMP_TRACK_LS_USERNAME, bad)
      expect(await getUsername()).toBe('samlee1')
    }
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('signupWithGoogle', () => {
  it('writes the username and profile in one batch for a new user', async () => {
    await signupWithGoogle()
    expect(commits).toEqual([
      ['usernames/samlee', 'userProfileData/u1'],
    ])
    expect(profileWrites[0]).toEqual({
      createdAt: new Date(T1).getTime(),
      displayName: 'Sam Lee',
      photoUrl: '',
      username: 'samlee',
      totalWorkouts: 0,
      totalExercises: 0,
      lastActive: new Date(T1).getTime(),
      lastActiveAt: 'SERVER_TIME',
    })
  })

  it('leaves a returning user with a profile alone', async () => {
    lastSignInTime = T2
    profiles.add('u1')
    await signupWithGoogle()
    expect(commits).toEqual([])
    expect(getDocs).not.toHaveBeenCalled()
  })

  it('writes only the profile when the uid already owns a name', async () => {
    lastSignInTime = T2
    usernames.push({ id: 'samlee8070000', uid: 'u1' })
    await signupWithGoogle()
    expect(commits).toEqual([['userProfileData/u1']])
    expect(profileWrites[0]).toMatchObject({ username: 'samlee8070000' })
  })

  it('adds a number only when the plain name is taken', async () => {
    usernames.push({ id: 'samlee', uid: 'someone' })
    await signupWithGoogle()
    expect(profileWrites[0].username).toBe('samlee2')
    expect(commits).toHaveLength(1)
  })

  it('fills the first gap in the numbers', async () => {
    for (const id of ['samlee', 'samlee2', 'samlee4']) {
      usernames.push({ id, uid: 'someone' })
    }
    await signupWithGoogle()
    expect(profileWrites[0].username).toBe('samlee3')
  })

  it('uses random digits once ten are taken', async () => {
    usernames.push({ id: 'samlee', uid: 'someone' })
    for (let n = 2; n <= 10; n++) usernames.push({ id: `samlee${n}`, uid: 'x' })
    await signupWithGoogle()
    expect(profileWrites[0].username).toMatch(/^samlee\d{7}$/)
  })

  it('takes the next name when someone claims the first one meanwhile', async () => {
    raced.add('samlee')
    otherTab = () => usernames.push({ id: 'samlee', uid: 'someone' })
    await signupWithGoogle()
    expect(commits).toHaveLength(1)
    expect(profileWrites[0].username).toBe('samlee2')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('stays signed in when another tab of the same user signs up first', async () => {
    otherTab = () => {
      usernames.push({ id: 'samlee8070000', uid: 'u1' })
      profiles.add('u1')
    }
    await signupWithGoogle()
    expect(commits).toEqual([])
    expect(signOut).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(auth.currentUser).not.toBeNull()
  })

  it('writes only the profile when another tab took a name but has no profile yet', async () => {
    otherTab = () => usernames.push({ id: 'samlee8070000', uid: 'u1' })
    await signupWithGoogle()
    expect(commits).toEqual([['userProfileData/u1']])
    expect(profileWrites[0]).toMatchObject({ username: 'samlee8070000' })
    expect(signOut).not.toHaveBeenCalled()
  })

  it('stays signed in when another tab writes the profile before the profile-only batch', async () => {
    lastSignInTime = T2
    usernames.push({ id: 'samlee8070000', uid: 'u1' })
    otherTab = () => profiles.add('u1')
    await signupWithGoogle()
    expect(commits).toEqual([])
    expect(signOut).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(auth.currentUser).not.toBeNull()
  })

  it('reports an error and signs out when every try loses', async () => {
    raced.add('samlee')
    await signupWithGoogle()
    expect(commits).toEqual([])
    expect(signOut).toHaveBeenCalled()
    expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(
      /Couldn't pick a username/
    )
  })
})

describe('signupWithGoogle when the popup fails', () => {
  const authError = (code: string) =>
    Object.assign(new Error(`Firebase: Error (${code}).`), { code })

  it('shows no toast when the user closes the popup', async () => {
    vi.mocked(signInWithPopup).mockRejectedValueOnce(
      authError('auth/popup-closed-by-user')
    )
    await signupWithGoogle()
    expect(toast.error).not.toHaveBeenCalled()
    expect(commits).toEqual([])
  })

  it('cancels the first popup silently when a second click opens another', async () => {
    let cancelFirst = () => {}
    vi.mocked(signInWithPopup).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          cancelFirst = () => reject(authError('auth/cancelled-popup-request'))
        })
    )
    const first = signupWithGoogle()
    const second = signupWithGoogle()
    cancelFirst()
    await Promise.all([first, second])
    expect(toast.error).not.toHaveBeenCalled()
    // The second popup signed in and created the profile once
    expect(commits).toHaveLength(1)
  })

  it('shows nothing for auth/user-cancelled', async () => {
    vi.mocked(signInWithPopup).mockRejectedValueOnce(
      authError('auth/user-cancelled')
    )
    await signupWithGoogle()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('tells the user to allow pop-ups when the popup is blocked', async () => {
    vi.mocked(signInWithPopup).mockRejectedValueOnce(
      authError('auth/popup-blocked')
    )
    await signupWithGoogle()
    expect(toast.error).toHaveBeenCalledWith(
      'Allow pop-ups for this site to sign in',
      expect.anything()
    )
  })

  it('lets a username lookup go on after a closed popup', async () => {
    vi.mocked(signInWithPopup).mockRejectedValueOnce(
      authError('auth/popup-closed-by-user')
    )
    await signupWithGoogle()
    await expect(getUsername()).resolves.toBeUndefined()
  })

  it('reports the credential before the profile work starts', async () => {
    const events: string[] = []
    vi.mocked(getDocs).mockImplementationOnce(async () => {
      events.push('profile')
      return { docs: [], forEach: () => {} } as never
    })
    await signupWithGoogle(undefined, () => events.push('credential'))
    expect(events).toEqual(['credential', 'profile'])
  })

  it('never reports a credential when the popup closes', async () => {
    vi.mocked(signInWithPopup).mockRejectedValueOnce(
      authError('auth/popup-closed-by-user')
    )
    const onCredential = vi.fn()
    await signupWithGoogle(undefined, onCredential)
    expect(onCredential).not.toHaveBeenCalled()
  })
})

describe('signupWithGoogle with a test account', () => {
  it('still uses the Google popup when the emulators are off', async () => {
    await signupWithGoogle({
      sub: 'google-test-alex',
      email: 'alex@example.com',
      name: 'Alex Tester',
    })

    expect(signInWithCredential).not.toHaveBeenCalled()
    expect(signInWithPopup).toHaveBeenCalled()
  })
})

describe('getUserData', () => {
  it('returns null for an unknown username without building a doc ref', async () => {
    expect(await getUserData('nobody')).toBeNull()
    expect(doc).not.toHaveBeenCalledWith(
      expect.anything(),
      'userProfileData',
      expect.anything()
    )
  })

  it('returns the profile of a known username', async () => {
    usernames.push({ id: 'sam', uid: 'u1' })
    profiles.add('u1')
    expect(await getUserData('sam')).toEqual({ username: 'sam' })
  })
})

it('watchOwnProfile hears when the server confirms a local copy', () => {
  ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
  watchOwnProfile(() => {})
  expect(vi.mocked(onSnapshot).mock.calls[0][1]).toEqual({
    includeMetadataChanges: true,
  })
})

describe('your own names', () => {
  beforeEach(() => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    usernames.push({ id: 'old', uid: 'u1' }, { id: 'kim', uid: 'u2' })
    localStorage.setItem(PUMP_TRACK_LS_USERNAME, '{"u1":"new"}')
  })

  it('knows an address under your current or an old username', async () => {
    expect(await isOwnUsername('new')).toBe(true)
    expect(await isOwnUsername('old')).toBe(true)
    expect(await isOwnUsername('kim')).toBe(false)
    expect(await isOwnUsername('nobody')).toBe(false)
  })

  it("doesn't call it someone else's when the lookup fails", async () => {
    vi.mocked(getDoc).mockRejectedValueOnce(new Error('offline'))
    expect(await isOwnUsername('old')).toBeUndefined()
  })

  it('looks up your own username without a read', async () => {
    expect(await getUIDFromUsername('new')).toBe('u1')
    expect(getDoc).not.toHaveBeenCalled()
  })
})

describe('updateUserActivity', () => {
  const HOUR = 60 * 60 * 1000

  it('stamps lastActiveAt with the server time, at most once an hour', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10 * HOUR)
    try {
      ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
      await updateUserActivity()
      await updateUserActivity()
      expect(updateDoc).toHaveBeenCalledTimes(1)
      expect(updateDoc).toHaveBeenCalledWith(
        { coll: 'userProfileData', id: 'u1' },
        { lastActiveAt: 'SERVER_TIME' }
      )
      now.mockReturnValue(11 * HOUR)
      await updateUserActivity()
      expect(updateDoc).toHaveBeenCalledTimes(2)
    } finally {
      now.mockRestore()
    }
  })

  it('does nothing when signed out', async () => {
    await updateUserActivity()
    expect(updateDoc).not.toHaveBeenCalled()
  })

  it('shows no message on failure and tries again next time', async () => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    vi.mocked(updateDoc).mockRejectedValueOnce(new Error('offline'))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await updateUserActivity()
    await tick()
    log.mockRestore()
    expect(toast.error).not.toHaveBeenCalled()
    await updateUserActivity()
    expect(updateDoc).toHaveBeenCalledTimes(2)
  })

  it('resolves without waiting for the server to ack the stamp', async () => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    vi.mocked(updateDoc).mockReturnValueOnce(new Promise<void>(() => {}))
    let done = false
    void updateUserActivity().then(() => (done = true))
    await tick()
    expect(updateDoc).toHaveBeenCalledTimes(1)
    expect(done).toBe(true)
  })

  it('never throws when localStorage throws', async () => {
    ;(auth as { currentUser: unknown }).currentUser = { uid: 'u1' }
    const get = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('SecurityError')
      })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await expect(updateUserActivity()).resolves.toBeUndefined()
    } finally {
      get.mockRestore()
      log.mockRestore()
    }
  })
})
