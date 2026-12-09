// Sync status and the writeId journal (backend overhaul plan, PR row 12, §2.6).
// Every user write goes through saveWrites: it journals the write, tracks its
// promise for the status line, and waits for the server at most
// SERVER_WAIT_MS, so an offline save never leaves a spinner up.
import { useSyncExternalStore } from 'react'
import { doc, getDocFromServer, waitForPendingWrites } from 'firebase/firestore'
import toast from 'react-hot-toast'
import { auth, db } from './firestore'
import { errorMessage } from '../util/errorMessage'

// How long a save waits for the server before it counts the local copy as
// enough. A refusal inside this time throws, so the caller can undo its
// screen. Offline, a save doesn't wait at all.
export const SERVER_WAIT_MS = 3000

export const JOURNAL_KEY = 'pumpTrackSyncJournal'
export const JOURNAL_CAP = 50
// An entry newer than this tab's start may belong to a write another tab is
// still handing to the SDK, so the startup check leaves it for next time.
const JOURNAL_MIN_AGE_MS = 2000

export type JournalEntry = {
  // Unique per entry. The batches of one import share a writeId.
  id: string
  writeId: string
  label: string
  path: string
  kind: 'set' | 'delete'
  uid: string
  at: number
}

// One write as the caller hands it over. `start` builds and sends the write,
// and runs again on Retry, so it must build a fresh batch each time.
export type SyncWrite = {
  start: () => Promise<unknown>
  journal?: { writeId: string; path: string; kind: 'set' | 'delete' } | null
}

type SaveOptions = {
  label: string
  // The message for a refusal, in the late toast and the status line.
  message?: (error: unknown) => string
  // A refusal this returns true for counts as done (a gone friend pair).
  // It may read the server first, so it can return a promise.
  ignoreError?: (error: unknown) => boolean | Promise<boolean>
}

export type SyncState = 'saved' | 'saving' | 'offline' | 'failed'
export type SyncSnapshot = {
  state: SyncState
  label: string | null
  message: string | null
}

// ---------- journal ----------

// localStorage can throw (private mode, full quota). A journal failure must
// never fail a save, so every access is caught.
export const readJournal = (): JournalEntry[] => {
  try {
    const raw = localStorage.getItem(JOURNAL_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const writeJournal = (entries: JournalEntry[]) => {
  try {
    localStorage.setItem(
      JOURNAL_KEY,
      JSON.stringify(entries.slice(-JOURNAL_CAP))
    )
  } catch (error) {
    console.log(error)
  }
}

// A newer write to the same doc replaces the older entry. The server keeps
// only the last writeId, so the older entry would read as lost.
const addEntry = (entry: JournalEntry) =>
  writeJournal([
    ...readJournal().filter(
      e => !(e.uid === entry.uid && e.path === entry.path)
    ),
    entry,
  ])

const removeEntry = (id: string) => {
  const entries = readJournal()
  const kept = entries.filter(e => e.id !== id)
  if (kept.length !== entries.length) writeJournal(kept)
}

// ---------- store ----------

let openWrites = 0
let startupChecks = 0
// Late refusals, keyed by the doc path the write touched (or a per-save id
// for a write with no journal). A success clears only the failure for its own
// key, so one landed save never hides another one's refusal. The uid is the
// user who made the write, so another user never sees or retries it.
type Failure = {
  uid: string | null
  label: string
  message: string
  retry: () => void
}
const failures = new Map<string, Failure>()
let snapshot: SyncSnapshot = { state: 'saved', label: null, message: null }
const listeners = new Set<() => void>()

export const isOffline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

const compute = (): SyncSnapshot => {
  if (openWrites + startupChecks > 0) {
    return {
      state: isOffline() ? 'offline' : 'saving',
      label: null,
      message: null,
    }
  }
  if (failures.size === 1) {
    const [only] = failures.values()
    return { state: 'failed', label: only.label, message: only.message }
  }
  if (failures.size > 1) {
    const [first] = failures.values()
    // The chip reads "{label} didn't save", so this reads "2 changes didn't
    // save". The title keeps the first refusal's reason.
    return {
      state: 'failed',
      label: `${failures.size} changes`,
      message: first.message,
    }
  }
  return { state: 'saved', label: null, message: null }
}

const emit = () => {
  const next = compute()
  if (
    next.state === snapshot.state &&
    next.label === snapshot.label &&
    next.message === snapshot.message
  ) {
    return
  }
  snapshot = next
  listeners.forEach(fn => fn())
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', emit)
  window.addEventListener('offline', emit)
}

export const getSyncSnapshot = () => snapshot
export const subscribeSync = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const useSyncStatus = () =>
  useSyncExternalStore(subscribeSync, getSyncSnapshot, getSyncSnapshot)

export const retryFailed = () => {
  const current = [...failures.values()]
  failures.clear()
  emit()
  current.forEach(f => f.retry())
}

export const dismissFailed = () => {
  failures.clear()
  emit()
}

// Called with the signed-in uid, or null on sign-out. Drops a failure that
// belongs to another user.
export const setSyncUser = (uid: string | null) => {
  let dropped = false
  failures.forEach((f, key) => {
    if (f.uid !== uid) {
      failures.delete(key)
      dropped = true
    }
  })
  if (dropped) emit()
}

// For tests.
export const resetSync = () => {
  openWrites = 0
  startupChecks = 0
  failures.clear()
  checkedUids.clear()
  emit()
}

// ---------- writes ----------

// One save as the caller sees it: `waiting` while the caller still awaits the
// result, `late` once it moved on, `thrown` once it got a refusal.
type SaveContext = {
  phase: 'waiting' | 'late' | 'thrown'
}

// Journals one write, starts it, and tracks it until it settles. The
// returned promise rejects with the write's own error.
const track = (
  write: SyncWrite,
  opts: SaveOptions,
  ctx: SaveContext
): Promise<void> => {
  const uid = auth?.currentUser?.uid ?? null
  const entryId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const journal = write.journal && uid ? write.journal : null
  const failureKey = write.journal?.path ?? `save-${entryId}`
  if (journal) {
    addEntry({
      ...journal,
      id: entryId,
      label: opts.label,
      uid: uid!,
      at: Date.now(),
    })
  }
  openWrites += 1
  emit()
  let promise: Promise<unknown>
  try {
    promise = write.start()
  } catch (error) {
    promise = Promise.reject(error)
  }
  const settle = () => {
    if (journal) removeEntry(entryId)
    openWrites -= 1
  }
  return promise.then(
    () => {
      settle()
      // A newer write to the same doc replaces the one that failed.
      failures.delete(failureKey)
      emit()
    },
    async (error: unknown) => {
      settle()
      let ignore = false
      try {
        ignore = (await opts.ignoreError?.(error)) ?? false
      } catch (checkError) {
        console.log(checkError)
      }
      if (ignore) {
        emit()
        return
      }
      // A refusal inside the wait goes to the caller, which undoes its screen
      // or keeps its form open, so a Retry here would fight it. Only a late
      // refusal, from the user who is still signed in, gets the chip.
      if (ctx.phase === 'late' && (auth?.currentUser?.uid ?? null) === uid) {
        console.log(error)
        failures.set(failureKey, {
          uid,
          label: opts.label,
          message: (opts.message ?? errorMessage)(error),
          retry: () => {
            // A Retry has no caller screen to undo, so it runs late from the
            // start, and a second refusal brings the chip back.
            saveWrites([write], opts, 'late').catch(() => {})
          },
        })
      }
      emit()
      throw error
    }
  )
}

// Waits at most SERVER_WAIT_MS for the commit, and not at all offline. A
// refusal inside the wait throws. `onLate` handles a later one.
const waitFor = async (
  commit: Promise<unknown>,
  ctx: SaveContext,
  onLate: (error: unknown) => void
): Promise<void> => {
  const watched = commit.then(
    () => 'done' as const,
    (error: unknown) => {
      if (ctx.phase === 'waiting') {
        ctx.phase = 'thrown'
        throw error
      }
      onLate(error)
      return 'done' as const
    }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = isOffline()
    ? Promise.resolve('timeout' as const)
    : new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), SERVER_WAIT_MS)
      })
  try {
    await Promise.race([watched, timeout])
  } finally {
    if (ctx.phase === 'waiting') ctx.phase = 'late'
    clearTimeout(timer)
  }
}

// Offline, a write's promise stays open until the device reconnects, though
// the cache already shows the write. This waits at most SERVER_WAIT_MS, and
// not at all offline. A refusal inside the wait throws to the caller. A later
// one shows a toast, since the caller has moved on.
export const waitForCommit = (
  commit: Promise<unknown>,
  label: string,
  message: (error: unknown) => string = errorMessage
): Promise<void> =>
  waitFor(commit, { phase: 'waiting' }, error => {
    console.log(error)
    toast.error(`${label} didn't save: ${message(error)}`, {
      position: 'bottom-center',
    })
  })

// The one way a user write is made, waited on, and reported. A multi-batch
// import passes one SyncWrite per batch, each with its own journal entry. A
// late refusal shows the failed chip with Retry instead of a toast.
export const saveWrites = (
  writes: SyncWrite[],
  opts: SaveOptions,
  phase: 'waiting' | 'late' = 'waiting'
) => {
  const ctx: SaveContext = { phase }
  return waitFor(
    Promise.all(writes.map(write => track(write, opts, ctx))),
    ctx,
    () => {}
  )
}

// ---------- startup check ----------

const checkedUids = new Set<string>()
const tabStartedAt = Date.now()

const codeOf = (error: unknown) =>
  (error as { code?: string } | null)?.code?.replace(/^firestore\//, '')

// True when the server holds what the entry wrote. A friendship doc that's
// gone reads as permission-denied, which counts as absent.
const entrySaved = async (entry: JournalEntry) => {
  let exists = false
  let writeId: unknown
  try {
    const snap = await getDocFromServer(doc(db, entry.path))
    exists = snap.exists()
    writeId = snap.data()?.writeId
  } catch (error) {
    if (codeOf(error) !== 'permission-denied') throw error
  }
  return entry.kind === 'delete' ? !exists : exists && writeId === entry.writeId
}

// Checks each entry against the server and toasts the lost ones. An entry
// that can't be read (offline, a server error) stays for the next start.
const checkEntries = async (entries: JournalEntry[]) => {
  const lost: string[] = []
  for (const entry of entries) {
    try {
      if (!(await entrySaved(entry))) lost.push(entry.label)
      removeEntry(entry.id)
    } catch (error) {
      console.log(error)
    }
  }
  if (lost.length > 0) {
    toast.error(
      `A change from before the reload didn't save: ${[...new Set(lost)].join(
        ', '
      )}`,
      { position: 'bottom-center' }
    )
  }
}

// Entries from the last JOURNAL_MIN_AGE_MS before this tab started are
// skipped at first, since another tab may still hold them. They get one more
// check this long after the first one.
export const RECHECK_MS = 5000

// Runs once per signed-in user per tab, and never blocks rendering. The SDK
// still holds writes queued before a reload. Once they drain, each leftover
// journal entry for this user is checked against the server. With the
// multi-tab cache, waitForPendingWrites also waits on writes another open tab
// queued, since it reads the shared queue.
export const checkJournal = (uid: string) => {
  if (checkedUids.has(uid)) return
  checkedUids.add(uid)
  startupChecks += 1
  emit()
  const done = () => {
    startupChecks -= 1
    emit()
  }
  const drain = () => {
    try {
      return waitForPendingWrites(db)
    } catch (error) {
      return Promise.reject(error)
    }
  }
  drain()
    .then(async () => {
      if (auth?.currentUser?.uid !== uid) {
        checkedUids.delete(uid)
        return
      }
      const mine = readJournal().filter(e => e.uid === uid)
      await checkEntries(
        mine.filter(e => e.at < tabStartedAt - JOURNAL_MIN_AGE_MS)
      )
      // Entries this tab wrote itself (at or after its start) are its own
      // open writes, so they're never rechecked.
      const skipped = new Set(
        mine
          .filter(
            e =>
              e.at >= tabStartedAt - JOURNAL_MIN_AGE_MS && e.at < tabStartedAt
          )
          .map(e => e.id)
      )
      if (skipped.size === 0) return
      setTimeout(() => {
        if (auth?.currentUser?.uid !== uid) return
        drain()
          .then(() => {
            if (auth?.currentUser?.uid !== uid) return
            return checkEntries(readJournal().filter(e => skipped.has(e.id)))
          })
          .catch((error: unknown) => console.log(error))
      }, RECHECK_MS)
    })
    .catch((error: unknown) => {
      // A user change rejects the wait. That user's check runs again when
      // they sign back in.
      console.log(error)
      checkedUids.delete(uid)
    })
    .finally(done)
}
