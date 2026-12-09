import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  uid: 'u1' as string | null,
  server: new Map<string, Record<string, unknown>>(),
  denied: new Set<string>(),
  drain: null as null | (() => Promise<void>),
}))

vi.mock('./firestore', () => ({
  db: {},
  auth: {
    get currentUser() {
      return h.uid ? { uid: h.uid } : null
    },
  },
}))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string) => ({ path }),
  getDocFromServer: async ({ path }: { path: string }) => {
    if (h.denied.has(path)) {
      throw Object.assign(new Error('denied'), { code: 'permission-denied' })
    }
    return {
      exists: () => h.server.has(path),
      data: () => h.server.get(path),
    }
  },
  waitForPendingWrites: () => (h.drain ? h.drain() : Promise.resolve()),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

import toast from 'react-hot-toast'
import {
  JOURNAL_CAP,
  JOURNAL_KEY,
  JournalEntry,
  RECHECK_MS,
  checkJournal,
  dismissFailed,
  getSyncSnapshot,
  readJournal,
  resetSync,
  retryFailed,
  saveWrites,
  setSyncUser,
} from './sync'

const deferred = () => {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const setOnline = (online: boolean) =>
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })

const entry = (e: Partial<JournalEntry>): JournalEntry => ({
  id: e.writeId ?? 'x',
  writeId: 'w1',
  label: 'Edit',
  path: 'usersData/u1/workouts/a',
  kind: 'set',
  uid: 'u1',
  at: 0,
  ...e,
})

const seed = (entries: JournalEntry[]) =>
  localStorage.setItem(JOURNAL_KEY, JSON.stringify(entries))

// The tab's start time as sync.ts saw it, close enough for the window
// between JOURNAL_MIN_AGE_MS before it and the start itself.
const loadedAt = Date.now()
const tabStart = () => loadedAt

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

let user = 0
// The startup check runs once per uid per tab, so each test gets a new uid.
const nextUser = () => {
  user += 1
  h.uid = `user${user}`
  return h.uid
}

beforeEach(() => {
  resetSync()
  localStorage.clear()
  h.server.clear()
  h.denied.clear()
  h.drain = null
  h.uid = 'u1'
  setOnline(true)
  vi.mocked(toast.error).mockClear()
})

describe('sync status', () => {
  it('is saving while a write is open, then saved', async () => {
    const d = deferred()
    const done = saveWrites([{ start: () => d.promise }], { label: 'Edit' })
    expect(getSyncSnapshot().state).toBe('saving')
    d.resolve()
    await done
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('is offline while a write is open and the device is offline', async () => {
    setOnline(false)
    const d = deferred()
    await saveWrites([{ start: () => d.promise }], { label: 'Edit' })
    expect(getSyncSnapshot().state).toBe('offline')
    setOnline(true)
    d.resolve()
    await flush()
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('a refusal inside the wait throws to the caller and shows no chip', async () => {
    await expect(
      saveWrites([{ start: () => Promise.reject(new Error('nope')) }], {
        label: 'Edit',
      })
    ).rejects.toThrow('nope')
    expect(getSyncSnapshot().state).toBe('saved')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a late refusal shows the failed chip, no toast, and Retry runs the write again', async () => {
    setOnline(false)
    const d = deferred()
    const start = vi
      .fn()
      .mockReturnValueOnce(d.promise)
      .mockResolvedValueOnce(undefined)
    await saveWrites([{ start }], { label: 'Edit' })
    setOnline(true)
    d.reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot()).toEqual({
      state: 'failed',
      label: 'Edit',
      message: 'nope',
    })
    expect(toast.error).not.toHaveBeenCalled()
    retryFailed()
    await flush()
    expect(start).toHaveBeenCalledTimes(2)
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('Retry after a failed multi-batch import reruns every refused batch', async () => {
    setOnline(false)
    const batches = [deferred(), deferred(), deferred()]
    const starts = batches.map(d =>
      vi.fn().mockReturnValueOnce(d.promise).mockResolvedValueOnce(undefined)
    )
    await saveWrites(
      starts.map(start => ({ start })),
      { label: 'Import' }
    )
    batches[0].resolve()
    batches[1].reject(new Error('nope'))
    batches[2].reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot().state).toBe('failed')
    retryFailed()
    await flush()
    expect(starts.map(start => start.mock.calls.length)).toEqual([1, 2, 2])
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it("a landed save keeps another doc's refusal, and the chip counts open failures", async () => {
    setOnline(false)
    const a = deferred()
    const b = deferred()
    const c = deferred()
    const startA = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockResolvedValueOnce(undefined)
    const startC = vi
      .fn()
      .mockReturnValueOnce(c.promise)
      .mockResolvedValueOnce(undefined)
    const write = (start: () => Promise<unknown>, path: string) => ({
      start,
      journal: { writeId: 'w', path, kind: 'set' as const },
    })
    await saveWrites([write(startA, 'usersData/u1/workouts/a')], {
      label: 'Workout',
    })
    await saveWrites([write(() => b.promise, 'usersData/u1/workouts/b')], {
      label: 'Workout',
    })
    await saveWrites([write(startC, 'usersData/u1/workouts/c')], {
      label: 'Workout',
    })
    a.reject(new Error('nope'))
    await flush()
    b.resolve()
    await flush()
    c.reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot().label).toBe('2 changes')
    setOnline(true)
    retryFailed()
    await flush()
    expect(startA).toHaveBeenCalledTimes(2)
    expect(startC).toHaveBeenCalledTimes(2)
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it("a newer save to the same doc clears that doc's refusal", async () => {
    setOnline(false)
    const a = deferred()
    const journal = {
      writeId: 'w',
      path: 'usersData/u1/workouts/a',
      kind: 'set' as const,
    }
    await saveWrites([{ start: () => a.promise, journal }], {
      label: 'Workout',
    })
    a.reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot().state).toBe('failed')
    await saveWrites([{ start: () => Promise.resolve(), journal }], {
      label: 'Workout',
    })
    await flush()
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('a Retry refused inside the wait brings the chip back', async () => {
    setOnline(false)
    const d = deferred()
    const start = vi
      .fn()
      .mockReturnValueOnce(d.promise)
      .mockRejectedValueOnce(new Error('again'))
    await saveWrites([{ start }], { label: 'Edit' })
    setOnline(true)
    d.reject(new Error('nope'))
    await flush()
    retryFailed()
    await flush()
    expect(start).toHaveBeenCalledTimes(2)
    expect(getSyncSnapshot()).toEqual({
      state: 'failed',
      label: 'Edit',
      message: 'again',
    })
  })

  it('Dismiss clears the failed chip without a retry', async () => {
    setOnline(false)
    const d = deferred()
    const start = vi.fn(() => d.promise)
    await saveWrites([{ start }], { label: 'Edit' })
    d.reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot().state).toBe('failed')
    dismissFailed()
    expect(getSyncSnapshot().state).toBe('saved')
    expect(start).toHaveBeenCalledTimes(1)
  })

  it("a user switch or sign-out drops the last user's failed chip", async () => {
    setOnline(false)
    const d = deferred()
    await saveWrites([{ start: () => d.promise }], { label: 'Edit' })
    d.reject(new Error('nope'))
    await flush()
    setSyncUser('u1')
    expect(getSyncSnapshot().state).toBe('failed')
    setSyncUser('u2')
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('a late refusal that lands after a user switch shows no chip', async () => {
    setOnline(false)
    const d = deferred()
    await saveWrites([{ start: () => d.promise }], { label: 'Edit' })
    h.uid = 'u2'
    d.reject(new Error('nope'))
    await flush()
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('a refusal the caller ignores leaves no failed state', async () => {
    const denied = Object.assign(new Error('x'), { code: 'permission-denied' })
    await saveWrites([{ start: () => Promise.reject(denied) }], {
      label: 'Remove',
      ignoreError: () => true,
    })
    expect(getSyncSnapshot().state).toBe('saved')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a late ignored refusal shows no toast', async () => {
    setOnline(false)
    const d = deferred()
    await saveWrites([{ start: () => d.promise }], {
      label: 'Remove',
      ignoreError: () => true,
    })
    d.reject(Object.assign(new Error('x'), { code: 'permission-denied' }))
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    expect(getSyncSnapshot().state).toBe('saved')
  })
})

describe('journal', () => {
  it('holds an entry while the write is open and drops it when it settles', async () => {
    const d = deferred()
    const done = saveWrites(
      [
        {
          start: () => d.promise,
          journal: { writeId: 'w1', path: 'p/a', kind: 'set' },
        },
      ],
      { label: 'Edit' }
    )
    expect(readJournal()).toMatchObject([
      { writeId: 'w1', path: 'p/a', kind: 'set', uid: 'u1', label: 'Edit' },
    ])
    d.resolve()
    await done
    expect(readJournal()).toEqual([])
  })

  it('a multi-batch import gets one entry per batch, each dropped on its own', async () => {
    setOnline(false)
    const a = deferred()
    const b = deferred()
    await saveWrites(
      [a, b].map((d, i) => ({
        start: () => d.promise,
        journal: { writeId: 'imp', path: `p/${i}`, kind: 'set' as const },
      })),
      { label: 'Import' }
    )
    expect(readJournal().map(e => e.path)).toEqual(['p/0', 'p/1'])
    a.resolve()
    await flush()
    expect(readJournal().map(e => e.path)).toEqual(['p/1'])
    b.resolve()
    await flush()
    expect(readJournal()).toEqual([])
  })

  it('a localStorage failure never fails a save', async () => {
    const set = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('quota')
      })
    try {
      await expect(
        saveWrites(
          [
            {
              start: () => Promise.resolve(),
              journal: { writeId: 'w1', path: 'p/a', kind: 'set' },
            },
          ],
          { label: 'Edit' }
        )
      ).resolves.toBeUndefined()
    } finally {
      set.mockRestore()
    }
  })

  it(`keeps at most ${JOURNAL_CAP} entries`, async () => {
    seed(
      Array.from({ length: JOURNAL_CAP }, (_, i) =>
        entry({ id: `e${i}`, writeId: `w${i}` })
      )
    )
    setOnline(false)
    await saveWrites(
      [
        {
          start: () => new Promise(() => {}),
          journal: { writeId: 'new', path: 'p/a', kind: 'set' },
        },
      ],
      { label: 'Edit' }
    )
    const entries = readJournal()
    expect(entries).toHaveLength(JOURNAL_CAP)
    expect(entries[entries.length - 1].writeId).toBe('new')
  })
})

describe('startup check', () => {
  const never = () => new Promise<void>(() => {})

  it('two writes to one doc, both saved: the older entry is gone, so nothing reads as lost', async () => {
    const path = 'usersData/u1/workouts/a'
    setOnline(false)
    await saveWrites(
      [{ start: never, journal: { writeId: 'e1', path, kind: 'set' } }],
      { label: 'Edit' }
    )
    await saveWrites(
      [{ start: never, journal: { writeId: 'e2', path, kind: 'set' } }],
      { label: 'Title' }
    )
    expect(readJournal().map(e => e.writeId)).toEqual(['e2'])
    // A reload: the same entries, checked by a new user session.
    const uid = nextUser()
    seed(readJournal().map(e => ({ ...e, uid, at: 0 })))
    h.server.set(path, { writeId: 'e2' })
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('add then delete of one doc, both saved: nothing reads as lost', async () => {
    const path = 'usersData/u1/workouts/a'
    setOnline(false)
    await saveWrites(
      [{ start: never, journal: { writeId: 'w1', path, kind: 'set' } }],
      { label: 'Workout' }
    )
    await saveWrites(
      [{ start: never, journal: { writeId: 'd1', path, kind: 'delete' } }],
      { label: 'Delete' }
    )
    expect(readJournal().map(e => e.kind)).toEqual(['delete'])
    const uid = nextUser()
    seed(readJournal().map(e => ({ ...e, uid, at: 0 })))
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('edit refused after reload shows the toast', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path, writeId: 'mine' })])
    h.server.set(path, { writeId: 'older' })
    checkJournal(uid)
    await flush()
    expect(toast.error).toHaveBeenCalledWith(
      "A change from before the reload didn't save: Edit",
      expect.anything()
    )
    expect(readJournal()).toEqual([])
  })

  it('saved edit after reload shows nothing', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path, writeId: 'mine' })])
    h.server.set(path, { writeId: 'mine' })
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    expect(readJournal()).toEqual([])
  })

  it('delete refused after reload shows the toast', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path, kind: 'delete', label: 'Delete' })])
    h.server.set(path, { writeId: 'older' })
    checkJournal(uid)
    await flush()
    expect(toast.error).toHaveBeenCalledWith(
      "A change from before the reload didn't save: Delete",
      expect.anything()
    )
  })

  it('a friend pair that reads as permission-denied counts as deleted', async () => {
    const uid = nextUser()
    seed([entry({ uid, path: 'friendships/a_b', kind: 'delete' })])
    h.denied.add('friendships/a_b')
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("checks only this user's entries, and leaves the others", async () => {
    const uid = nextUser()
    seed([entry({ id: 'other', uid: 'someone-else', path: 'p/x' })])
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    expect(readJournal()).toHaveLength(1)
  })

  it('leaves an entry newer than this tab for the next start (another tab may still hold it)', async () => {
    const uid = nextUser()
    seed([entry({ uid, path: 'p/new', at: Date.now() })])
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    expect(readJournal()).toHaveLength(1)
  })

  it('rechecks an entry from just before the tab started once, after RECHECK_MS', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    // Written by another tab 1 s before this tab started.
    seed([entry({ uid, path, writeId: 'mine', at: tabStart() - 1000 })])
    h.server.set(path, { writeId: 'older' })
    vi.useFakeTimers()
    try {
      checkJournal(uid)
      await vi.advanceTimersByTimeAsync(0)
      expect(toast.error).not.toHaveBeenCalled()
      expect(readJournal()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(RECHECK_MS)
      expect(toast.error).toHaveBeenCalledWith(
        "A change from before the reload didn't save: Edit",
        expect.anything()
      )
      expect(readJournal()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('never rechecks an entry this tab wrote after it started', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path, writeId: 'mine', at: Date.now() })])
    vi.useFakeTimers()
    try {
      checkJournal(uid)
      await vi.advanceTimersByTimeAsync(RECHECK_MS * 2)
      expect(toast.error).not.toHaveBeenCalled()
      expect(readJournal()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs once per user, so StrictMode double effects check once', async () => {
    const uid = nextUser()
    const drain = vi.fn(() => Promise.resolve())
    h.drain = drain
    checkJournal(uid)
    checkJournal(uid)
    await flush()
    expect(drain).toHaveBeenCalledTimes(1)
  })

  it('shows saving until the queue drains, without blocking', async () => {
    const uid = nextUser()
    const d = deferred()
    h.drain = () => d.promise
    checkJournal(uid)
    expect(getSyncSnapshot().state).toBe('saving')
    d.resolve()
    await flush()
    expect(getSyncSnapshot().state).toBe('saved')
  })

  it('a user change rejects the wait, checks nothing, and runs again on the next sign-in', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path, writeId: 'mine' })])
    const drain = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('user change'), { code: 'cancelled' })
      )
      .mockResolvedValueOnce(undefined)
    h.drain = drain
    checkJournal(uid)
    await flush()
    expect(toast.error).not.toHaveBeenCalled()
    expect(readJournal()).toHaveLength(1)
    expect(getSyncSnapshot().state).toBe('saved')
    h.server.set(path, { writeId: 'mine' })
    checkJournal(uid)
    await flush()
    expect(drain).toHaveBeenCalledTimes(2)
    expect(readJournal()).toEqual([])
  })

  it('an offline server read keeps the entry for the next start', async () => {
    const uid = nextUser()
    const path = `usersData/${uid}/workouts/a`
    seed([entry({ uid, path })])
    h.denied.clear()
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    h.server.clear()
    // A drained queue, then a failed read.
    const firestore = await import('firebase/firestore')
    vi.spyOn(firestore, 'getDocFromServer').mockRejectedValueOnce(
      Object.assign(new Error('offline'), { code: 'unavailable' })
    )
    checkJournal(uid)
    await flush()
    expect(readJournal()).toHaveLength(1)
    expect(toast.error).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})
