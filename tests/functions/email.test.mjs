// Friend email output must not change when the code moves. The snapshot holds
// buildFriendEmail output for fixed inputs, generated from index.ts before the
// split. `npm run test:functions` builds functions/ first.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

// firebase-admin is a dependency of functions/, not of the app. email.js calls
// getFirestore() when it loads, so the app has to exist first.
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp, getApps } = require('firebase-admin/app')
if (!getApps().length) initializeApp({ projectId: 'demo-pump-track' })
const { buildFriendEmail } = require('./lib/email.js')

const snapshot = JSON.parse(
  readFileSync(new URL('./email.snapshot.json', import.meta.url), 'utf8')
)

for (const kind of ['request', 'accepted']) {
  test(`${kind} email html and text unchanged`, () => {
    const { args, result } = snapshot[kind]
    assert.deepEqual(buildFriendEmail(...args), result)
  })
}
