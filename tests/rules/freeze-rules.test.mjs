// firestore.freeze.rules, the rollback rules: no client can write
// friendships, and the 1.9.x and workout paths still work. Run with
// `npm run test:rules`.
import { test, before, beforeEach, after } from 'node:test'
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import {
  doc, setDoc, getDoc, getDocs, updateDoc, deleteDoc, writeBatch,
  collection, query, where, serverTimestamp, increment,
} from 'firebase/firestore'
import { A, B, profileData, setupEnv, seed } from './helpers.mjs'

let env
const pairAB = A < B ? `${A}_${B}` : `${B}_${A}`
const db = uid => env.authenticatedContext(uid).firestore()
const admin = fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()))
const pending = () => ({
  users: [A, B].sort(), requester: A, recipient: B,
  status: 'pending', createdAt: serverTimestamp(),
})

before(async () => {
  env = await setupEnv('firestore.freeze.rules')
})
after(() => env.cleanup())
beforeEach(() => seed(env))

test('freeze: create refused', () =>
  assertFails(setDoc(doc(db(A), 'friendships', pairAB), pending())))
test('freeze: accept refused', async () => {
  await admin(f => setDoc(doc(f, 'friendships', pairAB), { ...pending(), createdAt: new Date() }))
  await assertFails(updateDoc(doc(db(B), 'friendships', pairAB), { status: 'accepted', acceptedAt: serverTimestamp() }))
})
test('freeze: delete refused', async () => {
  await admin(f => setDoc(doc(f, 'friendships', pairAB), { ...pending(), createdAt: new Date() }))
  await assertFails(deleteDoc(doc(db(A), 'friendships', pairAB)))
  await assertFails(deleteDoc(doc(db(B), 'friendships', pairAB)))
})
test('freeze: member get and list pass', async () => {
  await admin(f => setDoc(doc(f, 'friendships', pairAB), { ...pending(), createdAt: new Date() }))
  await assertSucceeds(getDoc(doc(db(A), 'friendships', pairAB)))
  await assertSucceeds(getDoc(doc(db(B), 'friendships', pairAB)))
  await assertSucceeds(getDocs(query(collection(db(B), 'friendships'), where('users', 'array-contains', B))))
  await assertFails(getDoc(doc(db('carol'), 'friendships', pairAB)))
})
test('freeze: workout batch passes', async () => {
  const f = db(A)
  const b = writeBatch(f)
  b.set(doc(f, 'usersData', A, 'workouts', 'w1'), { name: 'push', writeId: 'w1' })
  b.set(doc(f, 'usersData', A, 'exercises', 'e1'), { name: 'bench', workoutId: 'w1' })
  b.set(doc(f, 'usersData', A), { workoutTitles: { push: increment(1) } }, { merge: true })
  await assertSucceeds(b.commit())
})
test('freeze: old sign-up path passes', async () => {
  await admin(f => setDoc(doc(f, 'usernames', 'carolname'), { uid: 'carol' }))
  await assertSucceeds(setDoc(doc(db('carol'), 'userProfileData', 'carol'), profileData('carolname')))
})
