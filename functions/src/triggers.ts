// Firestore triggers for friend emails, friend counts, and workout totals.
// Row 7 of the backend overhaul plan, from the prototype's triggers.ts.
// They deploy with the PR 9 callables at cutover step 5.
import {
  onDocumentCreated,
  onDocumentDeleted,
  onDocumentWritten,
} from 'firebase-functions/v2/firestore'
import * as logger from 'firebase-functions/logger'
import { getFirestore, DocumentData, Firestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { buildFriendEmail, FriendEmailKind } from './email'

const REQUEST_EMAIL_GAP_MS = 24 * 60 * 60 * 1000
// Retries back off from 10 to 600 s for up to 24 h. Past 2 h the event is
// dropped, so a bug can't retry all day and a late email still makes sense.
export const MAX_EVENT_AGE_MS = 2 * 60 * 60 * 1000
const OPTS = {
  region: 'us-central1',
  memory: '256MiB' as const,
  cpu: 'gcf_gen1' as const,
  maxInstances: 5,
  retry: true,
}
// gRPC status codes on Firestore errors.
const ALREADY_EXISTS = 6

const db = (): Firestore => getFirestore()

type EventInfo = { id: string; time: string }

// True when the event is older than MAX_EVENT_AGE_MS. v2 CloudEvents carry
// the time in `event.time`. `event.timestamp` is the 1st gen field. A missing
// or unparseable time counts as stale, so the cutoff can't fail open.
export const isStaleEvent = (event: EventInfo, now = Date.now()) => {
  const ageMs = now - Date.parse(event.time)
  if (!Number.isFinite(ageMs)) {
    logger.error('dropped event with no usable time', { id: event.id, time: event.time })
    return true
  }
  if (ageMs > MAX_EVENT_AGE_MS) {
    logger.error('dropped stale event', { id: event.id, ageMs })
    return true
  }
  return false
}

// Errors a retry can't fix. Today only a user deleted from Auth.
const isPermanent = (e: unknown) =>
  (e as { code?: unknown })?.code === 'auth/user-not-found'

// The profile holds the username. Older accounts may only have it in the
// usernames collection, so fall back to the doc whose uid matches, the same
// way lookupUsername in callables.ts does.
const senderUsername = async (uid: string) => {
  const profile = await db().doc(`userProfileData/${uid}`).get()
  const fromProfile = profile.data()?.username
  if (typeof fromProfile === 'string' && fromProfile) return fromProfile
  const owned = await db().collection('usernames').where('uid', '==', uid).limit(1).get()
  return owned.empty ? '' : owned.docs[0].id
}

const emailFor = async (kind: FriendEmailKind, senderUID: string, recipientUID: string) => {
  const [recipient, sender, username] = await Promise.all([
    getAuth().getUser(recipientUID),
    getAuth().getUser(senderUID),
    senderUsername(senderUID),
  ])
  if (!recipient.email) return null
  return {
    to: [recipient.email],
    message: buildFriendEmail(kind, recipient.displayName ?? '', sender.displayName ?? '',
      username, sender.photoURL ?? ''),
  }
}

// One transaction: the profile read, the count, and the write. Two parallel
// invocations can't write a stale count last. Writes only on a change.
export const recountFriends = async (uid: string) => {
  const q = db().collection('friendships')
    .where('users', 'array-contains', uid).where('status', '==', 'accepted')
  const ref = db().doc(`userProfileData/${uid}`)
  await db().runTransaction(async tx => {
    const [snap, agg] = await Promise.all([tx.get(ref), tx.get(q.count())])
    if (!snap.exists) return
    const n = agg.data().count
    if (snap.data()?.numFriends !== n) tx.update(ref, { numFriends: n })
  })
}

const sendFriendshipEmail = async (
  eventId: string, before: DocumentData | undefined, after: DocumentData | undefined,
) => {
  // New pending request: one email per requester→recipient pair per 24 h.
  // The stamp and the mail doc go in one transaction, so a redelivered event
  // finds the stamp and a crash can't stamp without queuing the mail.
  if (!before && after?.status === 'pending' && !after.migrated) {
    const { requester, recipient } = after
    const mail = await emailFor('request', requester, recipient)
    const logRef = db().doc(`friendRequestEmailLog/${requester}_${recipient}`)
    await db().runTransaction(async tx => {
      const log = await tx.get(logRef)
      const last = log.data()?.sentAt
      const now = Date.now()
      if (typeof last === 'number' && now - last < REQUEST_EMAIL_GAP_MS) return
      tx.set(logRef, { sentAt: now })
      if (mail) tx.create(db().doc(`mail/${eventId}`), mail)
    })
  }
  // Pending to accepted, migrated or not: tell the requester. The mail doc id
  // is the event id, so a redelivered event hits ALREADY_EXISTS.
  if (before?.status === 'pending' && after?.status === 'accepted') {
    const mail = await emailFor('accepted', after.recipient, after.requester)
    if (mail) {
      try {
        await db().doc(`mail/${eventId}`).create(mail)
      } catch (e) {
        if ((e as { code?: unknown })?.code !== ALREADY_EXISTS) throw e
      }
    }
  }
}

// Recount first, in its own try, so an email error can't skip it. Then the
// email, where a permanent error is logged and dropped. A kept recount error
// is rethrown last, so the platform retries the event. The retry finds the
// email stamp or the mail doc and sends nothing twice.
export const handleFriendshipChange = async (
  eventId: string, before: DocumentData | undefined, after: DocumentData | undefined,
  recount: (uid: string) => Promise<void> = recountFriends,
) => {
  let recountError: unknown
  const was = before?.status === 'accepted'
  const is = after?.status === 'accepted'
  if (was !== is) {
    const users: string[] = (after ?? before)!.users
    const results = await Promise.allSettled(users.map(uid => recount(uid)))
    const failed = results.find(r => r.status === 'rejected')
    if (failed) recountError = (failed as PromiseRejectedResult).reason
  }
  try {
    await sendFriendshipEmail(eventId, before, after)
  } catch (e) {
    if (!isPermanent(e)) throw recountError ?? e
    logger.warn('friend email skipped', { id: eventId, code: (e as { code?: string }).code })
  }
  if (recountError) throw recountError
}

// One transaction: the profile read, both counts, and the write.
export const recountWorkouts = async (uid: string) => {
  const ref = db().doc(`userProfileData/${uid}`)
  const wq = db().collection(`usersData/${uid}/workouts`).count()
  const eq = db().collection(`usersData/${uid}/exercises`).count()
  await db().runTransaction(async tx => {
    const [snap, w, e] = await Promise.all([tx.get(ref), tx.get(wq), tx.get(eq)])
    if (!snap.exists) return
    const totalWorkouts = w.data().count
    const totalExercises = e.data().count
    const d = snap.data()
    if (d?.totalWorkouts !== totalWorkouts || d?.totalExercises !== totalExercises) {
      tx.update(ref, { totalWorkouts, totalExercises })
    }
  })
}

export const onFriendshipWritten = onDocumentWritten(
  { ...OPTS, document: 'friendships/{pairId}' },
  async event => {
    if (isStaleEvent(event)) return
    await handleFriendshipChange(event.id, event.data?.before.data(), event.data?.after.data())
  })

export const onWorkoutWritten = onDocumentWritten(
  { ...OPTS, document: 'usersData/{uid}/workouts/{workoutId}' },
  async event => {
    if (isStaleEvent(event)) return
    await recountWorkouts(event.params.uid)
  })

// The two exercise triggers exist for old tabs. Their updateExercise writes
// the exercise doc after the workout doc, and their import can put exercise
// docs in a later batch than the workout. An exercise update never changes a
// count, so updates don't trigger. PR 15 deletes both.
export const onExerciseCreated = onDocumentCreated(
  { ...OPTS, document: 'usersData/{uid}/exercises/{exerciseId}' },
  async event => {
    if (isStaleEvent(event)) return
    await recountWorkouts(event.params.uid)
  })

export const onExerciseDeleted = onDocumentDeleted(
  { ...OPTS, document: 'usersData/{uid}/exercises/{exerciseId}' },
  async event => {
    if (isStaleEvent(event)) return
    await recountWorkouts(event.params.uid)
  })
