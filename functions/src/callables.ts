// The 1.9.x callables in their cutover form (row 9 of the backend overhaul
// plan). They keep their v1 names, because Firebase can't turn a v1
// function into a v2 one in place. Tabs still on 1.9.x call them until they
// reload. PR 15 deletes them.
import * as functions from 'firebase-functions/v1'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { getFriendshipStatusFunc } from './relations'

const firestore = getFirestore()

const MAX_UID_LENGTH = 128

export const REFRESH_MESSAGE = 'PumpTrack was updated. Refresh the page.'

const requireAuth = (context: functions.https.CallableContext) => {
  if (!context.auth) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'only authenticated users can request'
    )
  }
  return context.auth
}

const requireCaller = (
  context: functions.https.CallableContext,
  uid: unknown
) => {
  const auth = requireAuth(context)
  if (auth.uid !== uid) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'uid does not match the signed-in user'
    )
  }
}

// A uid ends up in a document path, so it can't hold a slash or be a name
// Firestore reserves.
const isValidUID = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_UID_LENGTH &&
  !value.includes('/') &&
  value !== '.' &&
  value !== '..' &&
  !/^__.*__$/.test(value)

const requireUID = (value: unknown, name: string): string => {
  if (!isValidUID(value)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `${name} is missing or not valid`
    )
  }
  return value
}

const profileRef = (uid: string) => firestore.doc(`userProfileData/${uid}`)

// Friend writes and lists now go through the friendships collection, which
// a 1.9.x tab doesn't know about. Each of these refuses before any read or
// write, and the 1.9.x client shows the message in a toast.
const refuseOldTab = () =>
  functions.https.onCall(async () => {
    throw new functions.https.HttpsError('failed-precondition', REFRESH_MESSAGE)
  })

export const addFriend = refuseOldTab()
export const acceptFriendRequest = refuseOldTab()
export const removeFriend = refuseOldTab()
export const removeIncomingRequest = refuseOldTab()
export const removeOutgoingRequest = refuseOldTab()
export const getSuggestedFriends = refuseOldTab()
export const getUsersFriendData = refuseOldTab()

// Still answers, from friendships/{pair}. The 1.9.x profile page hides the
// friend button when this call fails, so a refusal would leave no hint to
// refresh. A click on the button then gets the refresh message.
export const getFriendshipStatus = functions.https.onCall(
  async (data, context) => {
    requireAuth(context)
    const currUID = requireUID(data?.currUID, 'currUID')
    const friendUID = requireUID(data?.friendUID, 'friendUID')
    requireCaller(context, currUID)
    return getFriendshipStatusFunc(currUID, friendUID)
  }
)

// Firestore's NOT_FOUND, thrown by update() on a missing doc.
const NOT_FOUND = 5

export const updateActivity = functions.https.onCall(async (data, context) => {
  requireCaller(context, data?.uid)
  try {
    await profileRef(data.uid).update({
      lastActive: new Date().getTime(),
      lastActiveAt: FieldValue.serverTimestamp(),
    })
  } catch (error: any) {
    if (error?.code !== NOT_FOUND) throw error
  }
})

// Only for the 1.9.x sign-up, which claims a name before it writes the
// profile. A caller who has a profile, or owns a name other than the one
// asked for, is refused. Renames are gone.
export const setUsername = functions.https.onCall(async (data, context) => {
  const { uid } = requireAuth(context)
  const username = data?.username
  // A Firestore doc id can't contain a slash, be . or .., or match __.*__
  if (
    typeof username !== 'string' ||
    username.length === 0 ||
    username.length > 100 ||
    username.includes('/') ||
    username === '.' ||
    username === '..' ||
    /^__.*__$/.test(username)
  ) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'username is not valid'
    )
  }

  const usernamesCollection = firestore.collection('usernames')
  const newDocRef = usernamesCollection.doc(username)

  await firestore.runTransaction(async transaction => {
    const [newDoc, profile] = await transaction.getAll(
      newDocRef,
      profileRef(uid)
    )
    // A retry of a claim that already went through.
    if (newDoc.exists && newDoc.data()?.uid === uid) return
    if (profile.exists) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'this account already has a username'
      )
    }
    const owned = await transaction.get(
      usernamesCollection.where('uid', '==', uid)
    )
    if (owned.docs.some(doc => doc.id !== username)) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'this account already has a username'
      )
    }
    if (newDoc.exists) {
      throw new functions.https.HttpsError(
        'already-exists',
        'username is taken'
      )
    }
    transaction.set(newDocRef, { uid })
  })
})

// The workout and exercise triggers keep the totals now, so the 1.9.x
// client's reported counts are ignored.
export const updateTotalWorkoutsAndExercises = functions.https.onCall(
  async () => {}
)
