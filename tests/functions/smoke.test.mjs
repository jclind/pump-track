// Smoke test for the built functions on the emulators. `npm run test:functions`
// builds functions/ and starts the Auth, Firestore, and Functions emulators,
// which set the *_EMULATOR_HOST variables read here.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env
if (!FIRESTORE_EMULATOR_HOST || !FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('no emulator hosts set; run this through npm run test:functions')
}
const FUNCTIONS_HOST = process.env.FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001'
const PROJECT = 'demo-pump-track'

// firebase-admin is a dependency of functions/, not of the app.
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp } = require('firebase-admin/app')
const { getAuth } = require('firebase-admin/auth')
const { getFirestore } = require('firebase-admin/firestore')

initializeApp({ projectId: PROJECT })
const db = getFirestore()

const A = 'smoke-a'
const B = 'smoke-b'
const PASSWORD = 'emulator-only'

// Signs in through the Auth emulator's REST API and returns an ID token.
const idToken = async uid => {
  const res = await fetch(
    `http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${uid}@example.com`, password: PASSWORD, returnSecureToken: true }),
    }
  )
  const body = await res.json()
  assert.ok(body.idToken, `sign-in failed for ${uid}`)
  return body.idToken
}

// Calls an onCall function the way the client SDK does.
const call = async (name, data, token) => {
  const res = await fetch(`http://${FUNCTIONS_HOST}/${PROJECT}/us-central1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data }),
  })
  return { status: res.status, body: await res.json() }
}

before(async () => {
  for (const uid of [A, B]) {
    await getAuth().createUser({ uid, email: `${uid}@example.com`, password: PASSWORD })
    await db.doc(`userProfileData/${uid}`).set({ username: `${uid}name`, displayName: uid })
  }
  // getFriendshipStatus reads the pair doc in the friendships collection.
  await db.doc(`friendships/${A}_${B}`).set({
    users: [A, B], requester: A, recipient: B, status: 'accepted', createdAt: new Date(),
  })
})

test('admin writes a doc and reads it back', async () => {
  await db.doc('smoke/doc').set({ n: 1 })
  const snap = await db.doc('smoke/doc').get()
  assert.deepEqual(snap.data(), { n: 1 })
})

test('getFriendshipStatus returns friends for two seeded friends', async () => {
  const res = await call('getFriendshipStatus', { currUID: A, friendUID: B }, await idToken(A))
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.result, 'friends')
})

test('getFriendshipStatus refuses a caller who is not currUID', async () => {
  const res = await call('getFriendshipStatus', { currUID: A, friendUID: B }, await idToken(B))
  assert.equal(res.body.error?.status, 'PERMISSION_DENIED')
})
