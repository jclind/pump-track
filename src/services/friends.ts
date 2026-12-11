// Friends data layer (backend overhaul plan, PR row 11). One document per
// pair in `friendships/{pairId}`, written by the client. One listener per
// signed-in user holds every pair that user is in, and every friends screen
// reads from it.
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  DocumentData,
  FieldPath,
  QueryDocumentSnapshot,
  Timestamp,
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  waitForPendingWrites,
  where,
} from 'firebase/firestore'
import { onAuthStateChanged } from 'firebase/auth'
import { getUIDFromUsername } from './auth'
import { auth, db } from './firestore'
import { SyncWrite, isOffline, saveWrites } from './sync'
import { usernameBase } from '../util/username'
import {
  CombinedFriendsData,
  FriendsStatusType,
  UserProfileDataType,
} from '../types'

const NOT_SIGNED_IN = 'You need to be signed in to do that.'
const USER_NOT_FOUND = "Couldn't find that user."
export const FRIEND_CHANGED = 'That request changed on another device.'
export const OFFLINE = "You're offline. This will save when you're back."
export const OFFLINE_CANCEL = "You're offline. Try again when you're back."
export const OFFLINE_READ = "You're offline, so this didn't load."
export const SAVE_FAILED = "Couldn't save that change. Try again later."

export type Friendship = {
  pairId: string
  other: string
  status: 'pending' | 'accepted'
  requester: string
  recipient: string
  // ms. A pending local write has no server time yet, so this is an estimate.
  date: number
}

type FriendshipsState = {
  uid: string | null
  ready: boolean
  // A snapshot has come in. A first one that failed leaves this false, and an
  // error after that keeps the lists already shown.
  loaded: boolean
  error: string | null
  friends: Friendship[]
  incoming: Friendship[]
  outgoing: Friendship[]
}

const emptyState = (uid: string | null): FriendshipsState => ({
  uid,
  ready: uid === null,
  loaded: false,
  error: null,
  friends: [],
  incoming: [],
  outgoing: [],
})

export const pairOf = (a: string, b: string) => [a, b].sort().join('_')

const errorCode = (error: unknown) =>
  (error as { code?: string } | null)?.code?.replace(/^firestore\//, '')

// Maps a failed friend write to the message the user sees (plan §2.6).
export const friendErrorMessage = (error: unknown) => {
  const code = errorCode(error)
  if (code === 'permission-denied') return FRIEND_CHANGED
  if (code === 'unavailable') return OFFLINE
  const message = (error as { message?: string } | null)?.message
  return message || String(error)
}

// The same for a list that couldn't load, where nothing is waiting to save.
export const loadErrorMessage = (error: unknown) =>
  errorCode(error) === 'unavailable' ? OFFLINE_READ : friendErrorMessage(error)

const toMillis = (value: unknown) =>
  value instanceof Timestamp
    ? value.toMillis()
    : typeof (value as { toMillis?: () => number })?.toMillis === 'function'
      ? (value as { toMillis: () => number }).toMillis()
      : typeof value === 'number'
        ? value
        : Date.now()

const toFriendship = (
  pairId: string,
  data: DocumentData,
  me: string
): Friendship => {
  const users = (data.users as string[]) ?? pairId.split('_')
  return {
    pairId,
    other: users.find(u => u !== me) ?? '',
    status: data.status,
    requester: data.requester,
    recipient: data.recipient,
    date: toMillis(
      data.status === 'accepted' && data.acceptedAt
        ? data.acceptedAt
        : data.createdAt
    ),
  }
}

const byDateDesc = (a: Friendship, b: Friendship) => b.date - a.date

// ---------- the listener store ----------

let state: FriendshipsState = emptyState(null)
const subscribers = new Set<() => void>()
let stopSnapshot: (() => void) | null = null
let stopAuth: (() => void) | null = null
let profileCache = new Map<string, Promise<UserProfileDataType | null>>()

const setState = (next: FriendshipsState) => {
  state = next
  subscribers.forEach(fn => fn())
}

// Points the store at a user. A new uid, or null on sign-out, drops the old
// listener and every cached pair and profile first, so one user's friends
// never show for another. The same uid with no listener (it failed) only
// restarts the listener and keeps the lists already shown.
export const setFriendshipsUser = (uid: string | null) => {
  if (state.uid === uid && (uid === null || stopSnapshot)) return
  stopSnapshot?.()
  stopSnapshot = null
  if (state.uid !== uid) {
    profileCache = new Map()
    setState(emptyState(uid))
  }
  if (!uid) return

  const q = query(
    collection(db, 'friendships'),
    where('users', 'array-contains', uid)
  )
  const stop = onSnapshot(
    q,
    snapshot => {
      // A late snapshot from a listener we already dropped.
      if (state.uid !== uid) return
      const pairs = snapshot.docs.map(d =>
        toFriendship(d.id, d.data({ serverTimestamps: 'estimate' }), uid)
      )
      setState({
        uid,
        ready: true,
        loaded: true,
        error: null,
        friends: pairs.filter(p => p.status === 'accepted').sort(byDateDesc),
        incoming: pairs
          .filter(p => p.status === 'pending' && p.recipient === uid)
          .sort(byDateDesc),
        outgoing: pairs
          .filter(p => p.status === 'pending' && p.requester === uid)
          .sort(byDateDesc),
      })
    },
    error => {
      if (state.uid !== uid) return
      console.log(error)
      // Firestore ends a listener after an error. Forget it so the next
      // subscribe or setFriendshipsUser for this uid starts a new one.
      if (stopSnapshot === stop) stopSnapshot = null
      setState({ ...state, ready: true, error: loadErrorMessage(error) })
    }
  )
  stopSnapshot = stop
}

const ensureStarted = () => {
  if (stopAuth) return
  stopAuth = onAuthStateChanged(auth, user =>
    setFriendshipsUser(user?.uid ?? null)
  )
}

// For tests: drop the listeners and forget everything.
export const resetFriendshipsStore = () => {
  stopAuth?.()
  stopAuth = null
  stopSnapshot?.()
  stopSnapshot = null
  profileCache = new Map()
  state = emptyState(null)
}

export const subscribeFriendships = (fn: () => void) => {
  ensureStarted()
  // Restart a listener that ended with an error.
  if (state.uid && !stopSnapshot) setFriendshipsUser(state.uid)
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}
export const getFriendshipsState = () => state

export const useFriendships = () =>
  useSyncExternalStore(subscribeFriendships, getFriendshipsState)

// Resolves with the store once the signed-in user's first snapshot is in.
const whenReady = (): Promise<FriendshipsState> => {
  ensureStarted()
  const uid = auth?.currentUser?.uid ?? null
  const isReady = () => state.ready && state.uid === uid
  if (isReady()) return Promise.resolve(state)
  return new Promise(resolve => {
    const stop = subscribeFriendships(() => {
      if (isReady()) {
        stop()
        resolve(state)
      }
    })
    // The auth callback may not have run yet for this user.
    setFriendshipsUser(uid)
    if (isReady()) {
      stop()
      resolve(state)
    }
  })
}

// ---------- profiles ----------

// Names and photos for the lists, one read per uid per session.
export const getProfile = (uid: string) => {
  let cached = profileCache.get(uid)
  if (!cached) {
    const cache = profileCache
    cached = getDoc(doc(db, 'userProfileData', uid))
      .then(snap =>
        snap.exists() ? (snap.data() as UserProfileDataType) : null
      )
      .catch(error => {
        cache.delete(uid)
        throw error
      })
    cache.set(uid, cached)
  }
  return cached
}

// After a change to a profile, so the next read gets the new one.
export const forgetProfile = (uid: string) => {
  profileCache.delete(uid)
}

export const combineWithProfiles = async (
  pairs: Friendship[]
): Promise<CombinedFriendsData[]> => {
  const profiles = await Promise.all(pairs.map(p => getProfile(p.other)))
  const combined: CombinedFriendsData[] = []
  pairs.forEach((pair, i) => {
    const profile = profiles[i]
    if (!profile) return
    combined.push({
      ...profile,
      friendUID: pair.other,
      friendUsername: profile.username,
      date: pair.date,
    })
  })
  return combined
}

type ListKind = 'friends' | 'incoming' | 'outgoing'

// One friends list with names and photos, live from the listener.
export const useFriendList = (kind: ListKind) => {
  const store = useFriendships()
  const pairs = store[kind]
  const [list, setList] = useState<CombinedFriendsData[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Goes up when the signal returns after a failed load, to load again.
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (!error) return
    const onOnline = () => setTries(n => n + 1)
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [error])

  // A first snapshot that failed leaves the store ready with no pairs. That
  // isn't an empty list, so the list stays null and the error shows. A later
  // error keeps the lists already shown.
  const neverLoaded = store.error !== null && list === null

  useEffect(() => {
    // No uid yet means sign-in is still being read, not that you have nobody.
    if (!store.ready || !store.uid || neverLoaded) return
    let live = true
    combineWithProfiles(pairs)
      .then(res => {
        if (live) {
          setList(res)
          setError(null)
        }
      })
      .catch(err => {
        console.log(err)
        if (live) setError(loadErrorMessage(err))
      })
    return () => {
      live = false
    }
  }, [pairs, store.ready, store.uid, neverLoaded, tries])

  return {
    list,
    loading: !store.ready || (list === null && !error && !store.error),
    error: store.error ?? error,
  }
}

// ---------- writes ----------

const newWriteId = () => crypto.randomUUID()

const requireUid = () => {
  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error(NOT_SIGNED_IN)
  return uid
}

// Every friend write goes through saveWrites, so an offline button stops
// spinning after the short wait and the status line tracks the write.
const write = async (
  label: string,
  write: SyncWrite,
  ignoreError?: (error: unknown) => boolean | Promise<boolean>,
  message: (error: unknown) => string = friendErrorMessage
) => {
  try {
    await saveWrites([write], {
      label,
      message,
      ignoreError,
    })
  } catch (error) {
    console.log(error)
    throw new Error(message(error), { cause: error })
  }
}

// The actions below throw on failure, so the buttons that call them can undo
// their optimistic state. The friendship trigger sends any emails.
export const sendFriendRequestTo = async (friendUID: string) => {
  const uid = requireUid()
  if (friendUID === uid) throw new Error(USER_NOT_FOUND)
  const pairId = pairOf(uid, friendUID)
  const ref = doc(db, 'friendships', pairId)
  const writeId = newWriteId()
  await write('Friend request', {
    start: () =>
      setDoc(ref, {
        users: pairId.split('_'),
        requester: uid,
        recipient: friendUID,
        status: 'pending',
        createdAt: serverTimestamp(),
        writeId,
      }),
    journal: { writeId, path: ref.path, kind: 'set' },
  })
}

export const acceptFriendRequestFrom = async (friendUID: string) => {
  const uid = requireUid()
  const ref = doc(db, 'friendships', pairOf(uid, friendUID))
  const writeId = newWriteId()
  await write('Accept', {
    start: () =>
      updateDoc(ref, {
        status: 'accepted',
        acceptedAt: serverTimestamp(),
        writeId,
      }),
    journal: { writeId, path: ref.path, kind: 'set' },
  })
}

// Cancels a request you sent. A plain delete can't tell a request from a
// friend, and one made offline could land hours after they accepted, so this
// asks the server first and needs a signal.
export const cancelFriendRequest = async (friendUID: string) => {
  const uid = requireUid()
  if (isOffline()) throw new Error(OFFLINE_CANCEL)
  const ref = doc(db, 'friendships', pairOf(uid, friendUID))
  await write(
    'Cancel',
    {
      start: async () => {
        // The request itself may still be on its way.
        await waitForPendingWrites(db)
        await runTransaction(db, async tx => {
          const pair = (await tx.get(ref)).data()
          if (!pair) return
          if (pair.status !== 'pending' || pair.requester !== uid) {
            throw new Error(FRIEND_CHANGED)
          }
          tx.delete(ref)
        })
      },
    },
    undefined,
    error =>
      errorCode(error) === 'unavailable'
        ? OFFLINE_CANCEL
        : friendErrorMessage(error)
  )
}

// Decline and remove are both one delete. The rules refuse a delete
// of a pair that's already gone (a double click, or another tab). The local
// cache drops the pair before the refusal comes back, so the listener can't
// tell a gone pair from a refused one. Ask the server instead: the refusal
// counts as done only if the server says the pair is absent. A member may
// read a missing pair, so this read is allowed.
export const deleteFriendship = async (friendUID: string) => {
  const uid = requireUid()
  const pairId = pairOf(uid, friendUID)
  const ref = doc(db, 'friendships', pairId)
  // A refused delete counts as done only if the server has no pair (a
  // double click, or another tab). Checked when the refusal arrives, even
  // after the button moved on.
  const gone = async (error: unknown) => {
    if (errorCode(error) !== 'permission-denied') return false
    return getDocFromServer(ref).then(
      snap => !snap.exists(),
      readError => {
        console.log(readError)
        return false
      }
    )
  }
  await write(
    'Remove',
    {
      start: () => deleteDoc(ref),
      journal: { writeId: newWriteId(), path: ref.path, kind: 'delete' },
    },
    gone,
    // A refusal that gets here means the server still has the pair, or the
    // read failed. Nothing changed on another device, so FRIEND_CHANGED
    // would be false.
    error =>
      errorCode(error) === 'permission-denied'
        ? SAVE_FAILED
        : friendErrorMessage(error)
  )
}

// ---------- reads ----------

export const statusWith = (
  store: FriendshipsState,
  otherUID: string
): FriendsStatusType => {
  if (store.friends.some(p => p.other === otherUID)) return 'friends'
  if (store.incoming.some(p => p.other === otherUID)) return 'incoming'
  if (store.outgoing.some(p => p.other === otherUID)) return 'outgoing'
  return 'not_friends'
}

// Where you stand with one user, live from the listener. Null until it's
// known, and for a null username (your own page, or no such user).
export const useFriendship = (
  username: string | null
): { uid: string; status: FriendsStatusType } | null => {
  const store = useFriendships()
  const [found, setFound] = useState<{ username: string; uid: string } | null>(
    null
  )

  useEffect(() => {
    if (!username) return
    let live = true
    const look = () => {
      getUIDFromUsername(username).then(uid => {
        if (live && uid) setFound({ username, uid })
      })
    }
    look()
    // A lookup that failed offline runs again once the signal is back.
    window.addEventListener('online', look)
    return () => {
      live = false
      window.removeEventListener('online', look)
    }
  }, [username])

  if (!username || found?.username !== username) return null
  if (!store.loaded) return null
  return { uid: found.uid, status: statusWith(store, found.uid) }
}

// Own count comes from the listener. Another user's count is the
// trigger-kept `numFriends` on their profile, read fresh each time.
export const getNumberOfFriends = async (username: string | null = null) => {
  try {
    const me = auth?.currentUser?.uid
    const uid = username ? await getUIDFromUsername(username) : me
    if (!uid) return undefined
    if (uid === me) return (await whenReady()).friends.length
    // Read fresh: the session profile cache would show a stale count.
    const snap = await getDoc(doc(db, 'userProfileData', uid))
    const profile = snap.data() as { numFriends?: number } | undefined
    return profile?.numFriends ?? 0
  } catch (error) {
    console.log(error)
    return undefined
  }
}

export const getNumIncoming = async () => {
  if (!auth?.currentUser?.uid) return undefined
  return (await whenReady()).incoming.length
}

export const getOwnProfile = async () => {
  const uid = auth?.currentUser?.uid
  return uid ? getProfile(uid) : null
}

const SEARCH_LIMIT = 10

// "alex t" -> "Alex T", the way Google writes a name.
const titleCase = (text: string) =>
  text
    .toLowerCase()
    .replace(/(^|[^\p{L}\p{M}'’])\p{L}/gu, letter => letter.toUpperCase())

// Everything in a field that starts with the text.
const startsWith = (field: string | FieldPath, text: string, max: number) => [
  where(field, '>=', text),
  where(field, '<', text + '\uf8ff'),
  limit(max),
]

// People whose username or real name starts with the text. An old username
// still finds its owner, and shows who they are now.
export const searchPeople = async (
  text: string
): Promise<SuggestedFriendData[]> => {
  const me = requireUid()
  const typed = text.trim()
  const prefix = usernameBase(typed)
  // "@alex" asks for a username.
  const name = /\p{L}/u.test(typed) && !typed.startsWith('@') && titleCase(typed)
  const [byUsername, byName] = await Promise.all([
    // One person can match twice here, by a name they had and one they have.
    prefix
      ? getDocs(
          query(
            collection(db, 'usernames'),
            ...startsWith(documentId(), prefix, SEARCH_LIMIT * 2)
          )
        )
      : null,
    name
      ? getDocs(
          query(
            collection(db, 'userProfileData'),
            ...startsWith('displayName', name, SEARCH_LIMIT)
          )
        )
      : null,
  ])
  const uids = new Set([
    ...(byName?.docs.map(d => d.id) ?? []),
    ...(byUsername?.docs.map(d => d.data().uid as string) ?? []),
  ])
  uids.delete(me)
  const found = await Promise.all(
    [...uids].map(async uid => {
      // Read again, since a username can change while the app is open.
      forgetProfile(uid)
      const profile = await getProfile(uid)
      return profile && { ...profile, uid }
    })
  )
  const people = found.filter(person => person !== null).slice(0, SEARCH_LIMIT)
  // With no signal the read answers from the cache, which holds few names.
  const fromCache = byUsername?.metadata.fromCache || byName?.metadata.fromCache
  if (fromCache && !people.length) throw new Error(OFFLINE_READ)
  return people
}

const SUGGESTION_PAGE = 20
const SUGGESTION_PAGES = 3
const SUGGESTIONS_WANTED = 10

// Recently active users, minus self and anyone already in a pair with us.
export type SuggestedFriendData = UserProfileDataType & { uid: string }
export const getSuggestedFriends = async (): Promise<
  SuggestedFriendData[] | undefined
> => {
  const uid = auth?.currentUser?.uid
  if (!uid) return undefined
  try {
    const store = await whenReady()
    const skip = new Set([
      uid,
      ...[...store.friends, ...store.incoming, ...store.outgoing].map(
        p => p.other
      ),
    ])
    const found: SuggestedFriendData[] = []
    let last: QueryDocumentSnapshot<DocumentData> | null = null
    for (let page = 0; page < SUGGESTION_PAGES; page++) {
      let q = query(
        collection(db, 'userProfileData'),
        orderBy('lastActiveAt', 'desc'),
        limit(SUGGESTION_PAGE)
      )
      if (last) q = query(q, startAfter(last))
      const snap = await getDocs(q)
      // No signal and nothing cached isn't the same as nobody to suggest.
      if (snap.metadata.fromCache && snap.empty && !page) return undefined
      snap.docs.forEach(d => {
        if (!skip.has(d.id)) {
          found.push({ ...(d.data() as UserProfileDataType), uid: d.id })
        }
      })
      if (
        snap.docs.length < SUGGESTION_PAGE ||
        found.length >= SUGGESTIONS_WANTED
      ) {
        break
      }
      last = snap.docs[snap.docs.length - 1]
    }
    return found.slice(0, SUGGESTIONS_WANTED)
  } catch (error) {
    console.log(error)
    return undefined
  }
}
