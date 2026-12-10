import {
  GoogleAuthProvider,
  User,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth'
import { TestAccount } from './testAccounts'
import { auth, db, emulatorsOn } from './firestore'
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { UserProfileDataType } from '../types'
import {
  PUMP_TRACK_LS_ACTIVITY,
  PUMP_TRACK_LS_USERNAME,
} from './PUMP_TRACK_LS'
import toast from 'react-hot-toast'
import { errorMessage, signInErrorMessage } from '../util/errorMessage'

const reportError = (error: unknown) => {
  console.log(error)
  const offline = (error as { code?: unknown } | null)?.code === 'unavailable'
  const message = offline
    ? "You're offline, so this didn't load."
    : errorMessage(error)
  // One toast per message: a page can make several reads that all fail alike.
  toast.error(message, { id: message, position: 'bottom-center' })
}

// Closing the Google popup, or opening a second one, shows nothing.
const reportSignInError = (error: unknown) => {
  const message = signInErrorMessage(error)
  if (!message) return
  console.log(error)
  toast.error(message, { position: 'bottom-center' })
}

// Settles when the sign-up in progress has written the profile. Signing in
// fires the auth listener straight away, so a username lookup waits for this
// instead of finding no profile.
let signupFinished: Promise<void> = Promise.resolve()

// Signs in through Google, or as a test account when the emulators are on.
// The Auth emulator accepts an unsigned token naming the account.
const signInWithGoogle = (testAccount?: TestAccount) => {
  if (testAccount && emulatorsOn) {
    const token = JSON.stringify({ ...testAccount, email_verified: true })
    return signInWithCredential(auth, GoogleAuthProvider.credential(token))
  }
  return signInWithPopup(auth, new GoogleAuthProvider())
}

// How many names to try before giving up when the generated one is taken.
const USERNAME_ATTEMPTS = 5

const randomSuffix = () =>
  Math.floor(Math.random() * 10_000_000)
    .toString()
    .padStart(7, '0')

const isPermissionDenied = (error: unknown) =>
  (error as { code?: string })?.code === 'permission-denied'

const pickedNoUsername = () =>
  new Error("Couldn't pick a username for your account. Try signing in again.")

// Creates whatever a sign-up left out. An earlier sign-up can stop after the
// usernames doc and before the profile (the old two-step sign-up did), so the
// repair query runs first. The usernames rule allows create only, so a uid
// that already owns a name gets a batch with the profile alone.
const completeSignup = async (user: User) => {
  const { displayName, email, photoURL: photoUrl, uid } = user
  const userProfileDocRef = doc(db, 'userProfileData', uid)
  const profileSnap = await getDoc(userProfileDocRef)
  if (profileSnap.exists()) return

  const createdAt = user.metadata.creationTime
    ? new Date(user.metadata.creationTime).getTime()
    : new Date().getTime()
  const name = displayName || email?.split('@')[0] || ''
  const profileFor = (username: string) => ({
    createdAt,
    displayName: displayName || '',
    photoUrl: photoUrl || '',
    username,
    totalWorkouts: 0,
    totalExercises: 0,
    // Old tabs read lastActive until the cleanup PR removes it.
    lastActive: createdAt,
    lastActiveAt: serverTimestamp(),
  })

  // A permission-denied can mean another tab signed up this same uid first.
  // Then the profile exists, or the uid owns a name, and a new name would only
  // fail again, so each try after a loss reads both again.
  let lost = false
  for (let attempt = 0; attempt < USERNAME_ATTEMPTS; attempt++) {
    if (lost && (await getDoc(userProfileDocRef)).exists()) return
    lost = false
    const batch = writeBatch(db)
    const owned = await findUsernameForUid(uid)
    if (owned) {
      batch.set(userProfileDocRef, profileFor(owned))
    } else {
      const suffix =
        attempt === 0 ? createdAt.toString().slice(-7) : randomSuffix()
      const username = generateUsername(name, suffix)
      const usernameRef = doc(db, 'usernames', username)
      if ((await getDoc(usernameRef)).exists()) continue
      batch.set(usernameRef, { uid })
      batch.set(userProfileDocRef, profileFor(username))
    }
    try {
      await batch.commit()
      return
    } catch (error) {
      // Someone claimed the name, or created this profile, after the reads.
      if (!isPermissionDenied(error)) throw error
      lost = true
    }
  }
  throw pickedNoUsername()
}

// onCredential runs once Google has handed back a user, before the profile
// work starts, so the caller can show progress for that part only.
export const signupWithGoogle = async (
  testAccount?: TestAccount,
  onCredential?: () => void
) => {
  let finishSignup = () => {}
  signupFinished = new Promise(resolve => {
    finishSignup = resolve
  })
  try {
    const cred = await signInWithGoogle(testAccount)
    onCredential?.()
    try {
      await completeSignup(cred.user)
    } catch (error) {
      // Signed in without a profile, the app has nothing to show. Signing out
      // lets the next sign-in try again.
      await signOut(auth).catch(() => {})
      throw error
    }
  } catch (error) {
    reportSignInError(error)
  } finally {
    finishSignup()
  }
}
export const logout = async () => {
  try {
    await signOut(auth)
  } catch (error) {
    reportError(error)
  }
}

// Null when no user has this username, undefined when the read failed, which
// shows its own message.
export const getUserData = async (
  username: string
): Promise<UserProfileDataType | null | undefined> => {
  const uid = await getUIDFromUsername(username)
  if (!uid) return uid
  try {
    const userDataRes = await getDoc(doc(db, 'userProfileData', uid))
    if (!userDataRes.exists()) return null
    return userDataRes.data() as UserProfileDataType
  } catch (error) {
    reportError(error)
  }
}

// Calls back with the signed-in user's profile now and on every change. The
// triggers update its counts a few seconds after a save. Returns a function
// that stops it.
export const watchOwnProfile = (
  onProfile: (profile: UserProfileDataType) => void
): (() => void) => {
  const uid = auth?.currentUser?.uid
  if (!uid) return () => {}
  return onSnapshot(
    doc(db, 'userProfileData', uid),
    snap => {
      if (snap.exists()) onProfile(snap.data() as UserProfileDataType)
    },
    // The page still has the profile it read when it opened.
    error => console.log(error)
  )
}

// Usernames end up in URLs (/user/:username) and Firestore doc ids, so keep
// only lowercase letters, digits and underscores. The rules refuse names over
// 100 characters, so cap the name part.
export const usernameBase = (name: string) =>
  name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 50)
export const generateUsername = (name: string, suffix: string) =>
  (usernameBase(name) || 'user') + suffix.replace(/[^a-z0-9_]/g, '')

const findUsernameForUid = async (uid: string) => {
  const q = query(collection(db, 'usernames'), where('uid', '==', uid))
  const queryRes = await getDocs(q)
  let username = ''
  queryRes.forEach(doc => {
    username = doc.id
  })
  return username
}

// A corrupt cache entry counts as a miss.
const readCachedUsername = (uid: string): string | null => {
  try {
    const cached = JSON.parse(localStorage.getItem(PUMP_TRACK_LS_USERNAME)!)
    const username = cached?.[uid]
    return typeof username === 'string' && username ? username : null
  } catch {
    return null
  }
}

export const getUsername = async (): Promise<string | undefined> => {
  try {
    await signupFinished
    const uid = auth?.currentUser?.uid
    if (uid) {
      const cachedUsername = readCachedUsername(uid)
      if (cachedUsername) {
        return cachedUsername
      }
      const profile = await getDoc(doc(db, 'userProfileData', uid))
      const username: string = profile.exists()
        ? profile.data()?.username ?? ''
        : ''
      if (username) {
        localStorage.setItem(
          PUMP_TRACK_LS_USERNAME,
          JSON.stringify({ [uid]: username })
        )
      }
      return username
    }
  } catch (error) {
    reportError(error)
  }
}
export const getUIDFromUsername = async (username: string) => {
  try {
    const usernamesRef = doc(db, 'usernames', username)
    const usernameRes = await getDoc(usernamesRef)
    if (!usernameRes.exists()) return null
    return usernameRes.data().uid ?? null
  } catch (error) {
    reportError(error)
  }
}

// Stamps lastActiveAt at most once an hour per device. A profile from before
// this field gets it on the first stamp. A lost stamp harms nothing, so a
// failure shows no message. The write starts without an await: with the
// persistent cache it settles only on server ack, and a workout save must not
// wait for that.
const ACTIVITY_INTERVAL_MS = 60 * 60 * 1000

const clearStamp = (key: string) => {
  try {
    localStorage.removeItem(key)
  } catch {
    // Storage off or full; the next call stamps again anyway.
  }
}

export const updateUserActivity = async () => {
  const uid = auth?.currentUser?.uid
  if (!uid) return
  const key = `${PUMP_TRACK_LS_ACTIVITY}:${uid}`
  try {
    const last = Number(localStorage.getItem(key))
    const now = Date.now()
    if (last && now - last < ACTIVITY_INTERVAL_MS && last <= now) return
    localStorage.setItem(key, String(now))
    updateDoc(doc(db, 'userProfileData', uid), {
      lastActiveAt: serverTimestamp(),
    }).catch(error => {
      clearStamp(key)
      console.log(error)
    })
  } catch (error) {
    clearStamp(key)
    console.log(error)
  }
}
