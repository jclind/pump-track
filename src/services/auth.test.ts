import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  generateUsername,
  getUserData,
  getUsername,
  signupWithGoogle,
  updateUserActivity,
} from './auth'
import { auth } from './firestore'
import { signInWithCredential, signInWithPopup, signOut } from 'firebase/auth'
import { doc, getDocs, updateDoc } from 'firebase/firestore'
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
  getDocs: vi.fn(async () => ({
    forEach: (cb: (d: { id: string }) => void) =>
      usernames.filter(u => u.uid === 'u1').forEach(u => cb({ id: u.id })),
  })),
  query: vi.fn(),
  where: vi.fn(),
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
    expect(found).toBe('samlee8070000')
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
      ['usernames/samlee8070000', 'userProfileData/u1'],
    ])
    expect(profileWrites[0]).toEqual({
      createdAt: new Date(T1).getTime(),
      displayName: 'Sam Lee',
      photoUrl: '',
      username: 'samlee8070000',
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

  it('tries another suffix when the username is taken', async () => {
    usernames.push({ id: 'samlee8070000', uid: 'someone' })
    await signupWithGoogle()
    expect(commits).toHaveLength(1)
    expect(commits[0][0]).toMatch(/^usernames\/samlee\d{7}$/)
    expect(commits[0][0]).not.toBe('usernames/samlee8070000')
  })

  it('retries with another suffix when a race loses with permission-denied', async () => {
    raced.add('samlee8070000')
    await signupWithGoogle()
    expect(commits).toHaveLength(1)
    expect(profileWrites[0].username).toMatch(/^samlee\d{7}$/)
    expect(profileWrites[0].username).not.toBe('samlee8070000')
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

  it('reports an error and signs out when every name is taken', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    usernames.push({ id: 'samlee8070000', uid: 'someone' })
    usernames.push({ id: 'samlee0000000', uid: 'someone' })
    try {
      await signupWithGoogle()
    } finally {
      random.mockRestore()
    }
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
      return { forEach: () => {} } as never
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

describe('generateUsername', () => {
  it('keeps only lowercase letters, digits and underscores', () => {
    expect(generateUsername('Sam Lee', '123')).toBe('samlee123')
    expect(generateUsername("José O'Brien-Smith", '1')).toBe(
      'joseobriensmith1'
    )
    expect(generateUsername('a/b?c#d%e.f', '9')).toBe('abcdef9')
    expect(generateUsername('snake_case', '0')).toBe('snake_case0')
  })

  it('falls back to user when nothing is left', () => {
    expect(generateUsername('李小龍', '42')).toBe('user42')
    expect(generateUsername('', '42')).toBe('user42')
  })

  it('caps the name part at 50 characters', () => {
    expect(generateUsername('x'.repeat(80), '1234567')).toHaveLength(57)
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
