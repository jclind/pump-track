// Placeholder so `npm run test:migration` runs in CI from the start. PR 10
// of the backend overhaul plan replaces it with the migration tests.
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('migration harness runs on the Firestore emulator', () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'FIRESTORE_EMULATOR_HOST is not set')
})
