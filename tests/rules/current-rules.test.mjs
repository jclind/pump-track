// The base cases for firestore.rules: who reads and writes usersData,
// profiles, and usernames, and that the old friend model's paths are closed.
// Run with `npm run test:rules`.
import { test, before, beforeEach, after } from 'node:test'
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { doc, setDoc, getDoc, getDocs, deleteDoc, collection } from 'firebase/firestore'
import { A, B, C, profileData, setupEnv, seed } from './helpers.mjs'

let env
const db = uid => env.authenticatedContext(uid).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const admin = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()))

before(async () => {
  env = await setupEnv('firestore.rules')
})
after(() => env.cleanup())
beforeEach(() => seed(env))

// ---------- usersData ----------
test('usersData: owner reads and writes', async () => {
  await assertSucceeds(setDoc(doc(db(A), 'usersData', A), { workoutTitles: { push: 1 } }))
  await assertSucceeds(getDoc(doc(db(A), 'usersData', A)))
  await assertSucceeds(setDoc(doc(db(A), 'usersData', A, 'workouts', 'w1'), { name: 'push' }))
  await assertSucceeds(getDocs(collection(db(A), 'usersData', A, 'workouts')))
  await assertSucceeds(deleteDoc(doc(db(A), 'usersData', A, 'workouts', 'w1')))
})
test('usersData: other user refused', async () => {
  await admin(f => setDoc(doc(f, 'usersData', A, 'workouts', 'w1'), { name: 'push' }))
  await assertFails(getDoc(doc(db(B), 'usersData', A)))
  await assertFails(setDoc(doc(db(B), 'usersData', A), { workoutTitles: {} }))
  await assertFails(getDoc(doc(db(B), 'usersData', A, 'workouts', 'w1')))
  await assertFails(setDoc(doc(db(B), 'usersData', A, 'workouts', 'w2'), { name: 'x' }))
})
test('usersData: signed-out refused', async () => {
  await assertFails(getDoc(doc(anon(), 'usersData', A)))
  await assertFails(setDoc(doc(anon(), 'usersData', A, 'workouts', 'w1'), { name: 'x' }))
})

// ---------- userProfileData ----------
test('profile: any signed-in user reads', async () => {
  await assertSucceeds(getDoc(doc(db(A), 'userProfileData', A)))
  await assertSucceeds(getDoc(doc(db(B), 'userProfileData', A)))
  await assertSucceeds(getDoc(doc(db(C), 'userProfileData', A)))
})
test('profile: signed-out read refused', () => assertFails(getDoc(doc(anon(), 'userProfileData', A))))
test('profile: owner creates with isNewProfile and an owned username', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: C }))
  await assertSucceeds(setDoc(doc(db(C), 'userProfileData', C), profileData('carolname')))
})
// Older clients wrote lastActive at sign-up.
test('profile: create with lastActive refused', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: C }))
  await assertFails(setDoc(doc(db(C), 'userProfileData', C), profileData('carolname', { lastActive: 1700000000000 })))
})
test('profile: create without a usernames doc refused', () =>
  assertFails(setDoc(doc(db(C), 'userProfileData', C), profileData('carolname'))))
test('profile: create with a username another uid owns refused', () =>
  assertFails(setDoc(doc(db(C), 'userProfileData', C), profileData('alicename'))))
test('profile: create for another uid refused', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: C }))
  await assertFails(setDoc(doc(db(A), 'userProfileData', C), profileData('carolname')))
})
test('profile: create with nonzero totals or an extra key refused', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: C }))
  await assertFails(setDoc(doc(db(C), 'userProfileData', C), profileData('carolname', { totalWorkouts: 3 })))
  await assertFails(setDoc(doc(db(C), 'userProfileData', C), profileData('carolname', { numFriends: 0 })))
})
test('profile: signed-out create refused', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: C }))
  await assertFails(setDoc(doc(anon(), 'userProfileData', C), profileData('carolname')))
})
test('profile: owner delete refused', async () => {
  await assertFails(deleteDoc(doc(db(A), 'userProfileData', A)))
})

// ---------- the old friend model, removed ----------
for (const sub of ['friends', 'incomingFriendRequests', 'outgoingFriendRequests']) {
  test(`${sub}: old path denied, owner included`, async () => {
    await admin(f => setDoc(doc(f, 'userProfileData', A, sub, B), { uid: B }))
    for (const f of [db(A), db(B), anon()]) {
      await assertFails(getDoc(doc(f, 'userProfileData', A, sub, B)))
      await assertFails(getDocs(collection(f, 'userProfileData', A, sub)))
      await assertFails(setDoc(doc(f, 'userProfileData', A, sub, 'x'), { uid: B }))
    }
  })
}

// ---------- usernames ----------
test('usernames: readable signed in, refused signed out', async () => {
  await assertSucceeds(getDoc(doc(db(C), 'usernames', 'alicename')))
  await assertFails(getDoc(doc(anon(), 'usernames', 'alicename')))
})
test('usernames: lone client write refused (no profile in batch)', async () => {
  await assertFails(setDoc(doc(db(C), 'usernames', 'carolname'), { uid: C }))
  await assertFails(deleteDoc(doc(db(A), 'usernames', 'alicename')))
  await assertFails(setDoc(doc(anon(), 'usernames', 'anonname'), { uid: 'x' }))
})

// ---------- anything else ----------
test('collections without a rule refused', async () => {
  await assertFails(getDoc(doc(db(A), 'mail', 'm1')))
  await assertFails(setDoc(doc(db(A), 'mail', 'm1'), { to: ['x'] }))
  await assertFails(getDoc(doc(db(A), 'outbox', 'm1')))
  await assertFails(setDoc(doc(db(A), 'outbox', 'm1'), { to: ['x'] }))
  await assertFails(getDoc(doc(db(A), 'friendRequestEmailLog', 'x')))
})
