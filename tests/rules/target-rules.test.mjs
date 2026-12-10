// Target rules from the backend overhaul plan (PR row 5): friendships, the
// sign-up batch, and profile updates. The first 48 tests are ported from the
// prototype with their names kept. The cases after them cover the v3 changes.
// Run with `npm run test:rules`.
import { test, before, beforeEach, after } from 'node:test'
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import {
  doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, writeBatch,
  collection, query, where, serverTimestamp, increment,
} from 'firebase/firestore'
import { profileData, setupEnv } from './helpers.mjs'

let env
const A = 'alice', B = 'bob', C = 'carol', U = 'under_score'
const pair = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)
const db = uid => env.authenticatedContext(uid).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const request = (from, to) => ({
  users: [from, to].sort(), requester: from, recipient: to,
  status: 'pending', createdAt: serverTimestamp(),
})

before(async () => {
  env = await setupEnv('firestore.rules')
})
after(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async ctx => {
    const f = ctx.firestore()
    for (const u of [A, B, C, U]) {
      await setDoc(doc(f, 'userProfileData', u), profileData(u + 'name'))
      await setDoc(doc(f, 'usernames', u + 'name'), { uid: u })
    }
  })
})
// ---------- friendships ----------
test('create by requester', () => assertSucceeds(setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))))
test('duplicate create is refused (it is an update)', async () => {
  await assertSucceeds(setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B)))
  await assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B)))
})
test('self pair refused', () => assertFails(setDoc(doc(db(A), 'friendships', `${A}_${A}`), { ...request(A, A), users: [A, A] })))
test('uid containing _ refused (as requester)', () => assertFails(setDoc(doc(db(U), 'friendships', pair(U, A)), request(U, A))))
test('uid containing _ refused (as recipient)', () => assertFails(setDoc(doc(db(A), 'friendships', pair(A, U)), request(A, U))))
test('forged requester refused', () => assertFails(setDoc(doc(db(C), 'friendships', pair(A, B)), request(A, B))))
test('pairId that does not match users refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pair(A, C)), request(A, B))))
test('users field in wrong order refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...request(A, B), users: [B, A] })))
test('client-set migrated refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...request(A, B), migrated: true })))
test('created as accepted refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...request(A, B), status: 'accepted' })))
test('recipient without a profile refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pair(A, 'ghost')), request(A, 'ghost'))))

test('accept by recipient', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertSucceeds(updateDoc(doc(db(B), 'friendships', pair(A, B)), { status: 'accepted', acceptedAt: serverTimestamp() }))
})
test('accept by requester refused', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertFails(updateDoc(doc(db(A), 'friendships', pair(A, B)), { status: 'accepted', acceptedAt: serverTimestamp() }))
})
test('accept twice refused', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await updateDoc(doc(db(B), 'friendships', pair(A, B)), { status: 'accepted', acceptedAt: serverTimestamp() })
  await assertFails(updateDoc(doc(db(B), 'friendships', pair(A, B)), { status: 'accepted', acceptedAt: serverTimestamp() }))
})
test('delete by requester and by recipient; outsider refused', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertFails(deleteDoc(doc(db(C), 'friendships', pair(A, B))))
  await assertSucceeds(deleteDoc(doc(db(B), 'friendships', pair(A, B))))
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertSucceeds(deleteDoc(doc(db(A), 'friendships', pair(A, B))))
})
test('delete of a pair doc that no longer exists (second tab) is refused', async () => {
  await assertFails(deleteDoc(doc(db(A), 'friendships', pair(A, B))))
})
test('get by member works even if missing; outsider refused', async () => {
  await assertSucceeds(getDoc(doc(db(A), 'friendships', pair(A, B))))
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertSucceeds(getDoc(doc(db(B), 'friendships', pair(A, B))))
  await assertFails(getDoc(doc(db(C), 'friendships', pair(A, B))))
})
test('list with array-contains me is accepted', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await setDoc(doc(db(C), 'friendships', pair(C, A)), request(C, A))
  const snap = await assertSucceeds(getDocs(query(collection(db(A), 'friendships'), where('users', 'array-contains', A))))
  if (snap.size !== 2) throw new Error('expected 2, got ' + snap.size)
})
test('list without filter refused; list for another uid refused', async () => {
  await assertFails(getDocs(collection(db(A), 'friendships')))
  await assertFails(getDocs(query(collection(db(A), 'friendships'), where('users', 'array-contains', B))))
})
test('setDoc on an existing pair is refused, from either side', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B)))
  await assertFails(setDoc(doc(db(B), 'friendships', pair(A, B)), request(B, A)))
})
test('two users requesting each other: second one refused, sees doc as recipient and can accept', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertFails(setDoc(doc(db(B), 'friendships', pair(A, B)), request(B, A)))
  const s = await getDoc(doc(db(B), 'friendships', pair(A, B)))
  if (s.data().recipient !== B) throw new Error('B should be recipient')
  await assertSucceeds(updateDoc(doc(db(B), 'friendships', pair(A, B)), { status: 'accepted', acceptedAt: serverTimestamp() }))
})
test('signed-out user refused everywhere', async () => {
  await assertFails(getDoc(doc(anon(), 'friendships', pair(A, B))))
  await assertFails(getDoc(doc(anon(), 'usernames', 'alicename')))
})

// ---------- sign-up ----------
const newBatch = (f, uid, name, extra = {}) => {
  const b = writeBatch(f)
  b.set(doc(f, 'usernames', name), { uid })
  b.set(doc(f, 'userProfileData', uid), profileData(name, extra))
  return b
}
test('sign-up batch: usernames + profile', () => assertSucceeds(newBatch(db('dave'), 'dave', 'dave1234567').commit()))
test('sign-up batch with lastActiveAt = serverTimestamp', () =>
  assertSucceeds(newBatch(db('dave'), 'dave', 'dave1234567', { lastActiveAt: serverTimestamp() }).commit()))
test('sign-up batch with a taken name refused', () => assertFails(newBatch(db('dave'), 'dave', 'alicename').commit()))
test('second claim by the same user refused', async () => {
  await newBatch(db('dave'), 'dave', 'dave1234567').commit()
  const f = db('dave')
  await assertFails(setDoc(doc(f, 'usernames', 'dave2'), { uid: 'dave' }))
  await assertFails(newBatch(f, 'dave', 'dave2').commit())
})
test('claiming a name for another uid refused', async () => {
  const f = db('dave')
  const b = writeBatch(f)
  b.set(doc(f, 'usernames', 'evename'), { uid: 'eve' })
  b.set(doc(f, 'userProfileData', 'dave'), profileData('evename'))
  await assertFails(b.commit())
})
test('username doc alone (no profile in the batch) refused', () =>
  assertFails(setDoc(doc(db('dave'), 'usernames', 'dave1'), { uid: 'dave' })))
test('bad username characters refused', () => assertFails(newBatch(db('dave'), 'dave', 'Dave.X').commit()))
test('reserved __x__ name refused (Firestore itself, INVALID_ARGUMENT)', async () => {
  try { await newBatch(db('dave'), 'dave', '__x__').commit() } catch (e) { if (['invalid-argument','permission-denied'].includes(e.code)) return; throw e }
  throw new Error('write went through')
})
test('profile with numFriends refused at sign-up', () =>
  assertFails(newBatch(db('dave'), 'dave', 'dave1', { numFriends: 0 }).commit()))
test('1.9.1 path: setUsername (admin) then client setDoc profile', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'usernames', 'frank0000001'), { uid: 'frank' }))
  await assertSucceeds(setDoc(doc(db('frank'), 'userProfileData', 'frank'), profileData('frank0000001')))
})
test('repair path: usernames doc exists from an earlier run, profile missing', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'usernames', 'gina1'), { uid: 'gina' }))
  const f = db('gina')
  const owned = await assertSucceeds(getDocs(query(collection(f, 'usernames'), where('uid', '==', 'gina'))))
  if (owned.size !== 1) throw new Error('repair query should find 1')
  await assertSucceeds(setDoc(doc(f, 'userProfileData', 'gina'), profileData('gina1')))
})
test('profile pointing at someone else\'s username refused', () =>
  assertFails(setDoc(doc(db('dave'), 'userProfileData', 'dave'), profileData('alicename'))))

// ---------- profile updates ----------
test('owner may change displayName, photoUrl, lastActiveAt', () =>
  assertSucceeds(updateDoc(doc(db(A), 'userProfileData', A), {
    displayName: 'New', photoUrl: 'https://lh3.googleusercontent.com/a/p.png', lastActiveAt: serverTimestamp(),
  })))
// A profile from before lastActiveAt existed gets the field on its first stamp
// (the client's hourly activity write, backend overhaul plan PR 6).
test('activity stamp alone on a profile with no lastActiveAt', () =>
  assertSucceeds(updateDoc(doc(db(A), 'userProfileData', A), { lastActiveAt: serverTimestamp() })))
test('owner may clear photoUrl', () => assertSucceeds(updateDoc(doc(db(A), 'userProfileData', A), { photoUrl: '' })))
for (const [k, v] of [['totalWorkouts', 5], ['totalExercises', 5], ['numFriends', 3], ['username', 'x'], ['lastActive', 1], ['createdAt', 1]]) {
  test(`owner may not change ${k}`, () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { [k]: v })))
}
test('increment on a count refused', () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { totalWorkouts: increment(1) })))
test('http photoUrl refused', () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { photoUrl: 'http://x' })))
test('photoUrl on another https host refused', () =>
  assertFails(updateDoc(doc(db(A), 'userProfileData', A), { photoUrl: 'https://evil.test/p.png' })))
test('photoUrl on a look-alike Google host refused', () =>
  assertFails(updateDoc(doc(db(A), 'userProfileData', A), { photoUrl: 'https://lh3.googleusercontent.com.evil.test/p.png' })))
test('Google profile photoUrl passes', () =>
  assertSucceeds(updateDoc(doc(db(A), 'userProfileData', A), { photoUrl: 'https://lh5.googleusercontent.com/a/x=s96-c' })))
test('empty displayName refused', () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { displayName: '' })))
test('client-chosen lastActiveAt refused', () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { lastActiveAt: new Date() })))
test('long displayName refused', () => assertFails(updateDoc(doc(db(A), 'userProfileData', A), { displayName: 'x'.repeat(101) })))
test('another user may not update my profile', () => assertFails(updateDoc(doc(db(B), 'userProfileData', A), { displayName: 'x' })))
test('suggestions query on profiles works', () =>
  assertSucceeds(getDocs(query(collection(db(A), 'userProfileData')))))

// ---------- v3 changes ----------
const accept = (extra = {}) => ({ status: 'accepted', acceptedAt: serverTimestamp(), ...extra })
test('create with writeId', () =>
  assertSucceeds(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...request(A, B), writeId: 'w'.repeat(40) })))
test('accept with writeId', async () => {
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertSucceeds(updateDoc(doc(db(B), 'friendships', pair(A, B)), accept({ writeId: 'w1' })))
})
test('writeId over 40 characters refused', async () => {
  await assertFails(setDoc(doc(db(A), 'friendships', pair(A, B)), { ...request(A, B), writeId: 'w'.repeat(41) }))
  await setDoc(doc(db(A), 'friendships', pair(A, B)), request(A, B))
  await assertFails(updateDoc(doc(db(B), 'friendships', pair(A, B)), accept({ writeId: 'w'.repeat(41) })))
  await assertFails(updateDoc(doc(db(B), 'friendships', pair(A, B)), accept({ writeId: 7 })))
})
test('sign-up with a name the uid already owns: profile-only batch passes', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'usernames', 'hank1'), { uid: 'hank' }))
  const f = db('hank')
  const b = writeBatch(f)
  b.set(doc(f, 'userProfileData', 'hank'), profileData('hank1', { lastActiveAt: serverTimestamp() }))
  await assertSucceeds(b.commit())
})
test('sign-up with a name the uid already owns: two-doc batch refused', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'usernames', 'hank1'), { uid: 'hank' }))
  await assertFails(newBatch(db('hank'), 'hank', 'hank1').commit())
})
test('migrationState: client read and write refused', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'migrationState', 'friendships'), { lastRun: 'apply' }))
  await assertFails(getDoc(doc(db(A), 'migrationState', 'friendships')))
  await assertFails(setDoc(doc(db(A), 'migrationState', 'friendships'), { lastRun: 'reverse' }))
})
test('friendshipMigrations: client read refused', async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'friendshipMigrations', pair(A, B)), { status: 'accepted' }))
  await assertFails(getDoc(doc(db(A), 'friendshipMigrations', pair(A, B))))
  await assertFails(getDocs(collection(db(A), 'friendshipMigrations')))
})
