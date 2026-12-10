// Username rules: what a rename may and may not do. Sign-up is in
// target-rules.test.mjs. Run with `npm run test:rules`.
import { test, before, beforeEach, after } from 'node:test'
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import {
  deleteDoc, deleteField, doc, getDoc, setDoc, updateDoc, writeBatch,
} from 'firebase/firestore'
import { A, B, profileData, seed, setupEnv } from './helpers.mjs'

let env
const db = uid => env.authenticatedContext(uid).firestore()
const admin = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()))
const profile = (f, uid) => doc(f, 'userProfileData', uid)
const nameDoc = (f, name) => doc(f, 'usernames', name)

before(async () => { env = await setupEnv('firestore.rules') })
after(() => env.cleanup())
beforeEach(() => seed(env))

// What changeUsername in src/services/auth.ts commits. `claim: false` is a
// rename back to a name the account already holds.
const rename = (uid, name, { changes = 1, claim = true, extra = {} } = {}) => {
  const f = db(uid)
  const b = writeBatch(f)
  if (claim) b.set(nameDoc(f, name), { uid })
  b.update(profile(f, uid), { username: name, usernameChanges: changes, ...extra })
  return b.commit()
}

test('rename claims the name and keeps the old one', async () => {
  await assertSucceeds(rename(A, 'liftking'))
  await assertSucceeds(rename(A, 'lift_queen', { changes: 2 }))
  const old = await getDoc(nameDoc(db(B), 'alicename'))
  if (old.data()?.uid !== A) throw new Error('the old name should still be hers')
})
test('rename back to a name you hold', async () => {
  await rename(A, 'liftking')
  await assertSucceeds(rename(A, 'alicename', { changes: 2, claim: false }))
})
test('rename back to a held name that breaks the new format', async () => {
  const long = 'x'.repeat(57)
  await admin(f => setDoc(nameDoc(f, long), { uid: A }))
  await assertSucceeds(rename(A, long, { claim: false }))
})
test('rename and activity stamp fields can go together', () =>
  assertSucceeds(rename(A, 'liftking', { extra: { displayName: 'Alice' } })))

test("someone else's name refused, claimed or not", async () => {
  await assertFails(rename(A, 'bobname'))
  await assertFails(rename(A, 'bobname', { claim: false }))
})
test("someone else's old name refused", async () => {
  await rename(B, 'bobby')
  await assertFails(rename(A, 'bobname'))
  await assertFails(rename(A, 'bobname', { claim: false }))
})
test('a name nobody holds, without claiming it, refused', () =>
  assertFails(rename(A, 'liftking', { claim: false })))
test('claiming a name without making it your username refused', async () => {
  await assertFails(setDoc(nameDoc(db(A), 'liftking'), { uid: A }))
  const f = db(A)
  const b = writeBatch(f)
  b.set(nameDoc(f, 'liftking'), { uid: A })
  b.set(nameDoc(f, 'spare'), { uid: A })
  b.update(profile(f, A), { username: 'liftking', usernameChanges: 1 })
  await assertFails(b.commit())
})
test("claiming a name in someone else's uid refused", async () => {
  const f = db(A)
  const b = writeBatch(f)
  b.set(nameDoc(f, 'liftking'), { uid: B })
  b.update(profile(f, A), { username: 'liftking', usernameChanges: 1 })
  await assertFails(b.commit())
})
test("renaming someone else's profile refused", async () => {
  const f = db(A)
  const b = writeBatch(f)
  b.set(nameDoc(f, 'liftking'), { uid: A })
  b.update(profile(f, B), { username: 'liftking', usernameChanges: 1 })
  await assertFails(b.commit())
})
test('extra fields on the name refused', async () => {
  const f = db(A)
  const b = writeBatch(f)
  b.set(nameDoc(f, 'liftking'), { uid: A, note: 'x' })
  b.update(profile(f, A), { username: 'liftking', usernameChanges: 1 })
  await assertFails(b.commit())
})

for (const bad of ['al', 'x'.repeat(31), '_sam', 'sam_', 'Sam', 'sam-lee', 'admin', 'support']) {
  test(`rename to "${bad}" refused`, () => assertFails(rename(A, bad)))
}
test('a reserved name refused at sign-up', () => {
  const f = db('dave')
  const b = writeBatch(f)
  b.set(nameDoc(f, 'admin'), { uid: 'dave' })
  b.set(profile(f, 'dave'), profileData('admin'))
  return assertFails(b.commit())
})
test('a two-letter name passes at sign-up', () => {
  const f = db('dave')
  const b = writeBatch(f)
  b.set(nameDoc(f, 'li'), { uid: 'dave' })
  b.set(profile(f, 'dave'), profileData('li'))
  return assertSucceeds(b.commit())
})

test('the count has to go up by one', async () => {
  for (const changes of [0, 2, -1, 1.5, '1']) await assertFails(rename(A, 'liftking', { changes }))
  const f = db(A)
  const b = writeBatch(f)
  b.set(nameDoc(f, 'liftking'), { uid: A })
  b.update(profile(f, A), { username: 'liftking' })
  await assertFails(b.commit())
})
test('the count alone refused, and so is removing it', async () => {
  await assertFails(updateDoc(profile(db(A), A), { usernameChanges: 1 }))
  await rename(A, 'liftking')
  await assertFails(updateDoc(profile(db(A), A), { usernameChanges: 0 }))
  await assertFails(updateDoc(profile(db(A), A), { usernameChanges: deleteField() }))
  await assertFails(rename(A, 'another', { changes: deleteField() }))
})
test('the count alone refused in a sign-up', () => {
  const f = db('dave')
  const b = writeBatch(f)
  b.set(nameDoc(f, 'dave'), { uid: 'dave' })
  b.set(profile(f, 'dave'), profileData('dave', { usernameChanges: -100 }))
  return assertFails(b.commit())
})
test('20 renames, then no more', async () => {
  await admin(f => updateDoc(profile(f, A), { usernameChanges: 19 }))
  await assertSucceeds(rename(A, 'liftking', { changes: 20 }))
  await assertFails(rename(A, 'another', { changes: 21 }))
})
test('removing the username refused', () =>
  assertFails(updateDoc(profile(db(A), A), { username: deleteField(), usernameChanges: 1 })))
test('nobody can change or delete a name', async () => {
  await assertFails(deleteDoc(nameDoc(db(A), 'alicename')))
  await assertFails(updateDoc(nameDoc(db(A), 'alicename'), { uid: B }))
  await assertFails(setDoc(nameDoc(db(B), 'alicename'), { uid: B }))
})
test('the rest of the profile still updates', async () => {
  await rename(A, 'liftking')
  await assertSucceeds(updateDoc(profile(db(A), A), { displayName: 'Alice' }))
  await assertFails(updateDoc(profile(db(A), A), { totalWorkouts: 5 }))
})
