// Smoke test for the built functions on the emulators. `npm run test:functions`
// builds functions/ and starts the Auth, Firestore, and Functions emulators,
// which set the *_EMULATOR_HOST variables read here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('no emulator hosts set; run this through npm run test:functions')
}
process.env.GCLOUD_PROJECT ||= 'demo-pump-track'

// firebase-admin is a dependency of functions/, not of the app. Loading the
// built functions runs initializeApp().
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const fns = require('./lib/index.js')
const { getFirestore } = require('firebase-admin/firestore')
const db = getFirestore()

test('admin writes a doc and reads it back', async () => {
  await db.doc('smoke/doc').set({ n: 1 })
  const snap = await db.doc('smoke/doc').get()
  assert.deepEqual(snap.data(), { n: 1 })
})

// `firebase deploy --only functions` offers to delete any live function that
// isn't exported, so a new or missing export should be on purpose.
test('exports only the three triggers in use', () => {
  const deployed = Object.keys(fns).filter(name => fns[name]?.__endpoint)
  assert.deepEqual(deployed.sort(), ['onFriendshipWritten', 'onWorkoutWritten', 'processOutbox'])
})
