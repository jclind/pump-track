// remove-old-model.mjs on the emulator. `npm run test:migration` runs it.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HOST = process.env.FIRESTORE_EMULATOR_HOST
if (!HOST) throw new Error('FIRESTORE_EMULATOR_HOST is not set; run this through npm run test:migration')
process.env.GCLOUD_PROJECT ||= 'demo-pump-track'
const PROJECT = process.env.GCLOUD_PROJECT
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp } = require('firebase-admin/app')
const { getFirestore } = require('firebase-admin/firestore')
initializeApp({ projectId: PROJECT })
const db = getFirestore()

const script = (name, ...args) => {
  const r = spawnSync(process.execPath, [`scripts/migration/${name}`, ...args], { cwd: ROOT, encoding: 'utf8', env: process.env })
  return { code: r.status, out: r.stdout + r.stderr }
}
const ok = r => { assert.equal(r.code, 0, r.out); return r.out }

// Every doc in the database, keyed by path.
const everything = async () => {
  const out = {}
  const walk = async coll => {
    for (const ref of await coll.listDocuments()) {
      const snap = await ref.get()
      if (snap.exists) out[ref.path] = snap.data()
      for (const sub of await ref.listCollections()) await walk(sub)
    }
  }
  for (const c of await db.listCollections()) await walk(c)
  return out
}
const isOld = path => /^(userProfileData\/[^/]+\/|friendshipMigrations\/|migrationState\/)/.test(path)

beforeEach(async () => {
  const res = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  assert.ok(res.ok)
  ok(script('seed-shape.mjs'))
})

test('--apply deletes the old model and nothing else', async () => {
  ok(script('migrate.mjs', '--apply'))
  // A deleted profile that left a friend doc behind.
  await db.doc('userProfileData/gone/friends/u01').set({ friendUID: 'u01', date: 1 })
  const before = await everything()
  assert.ok(Object.keys(before).some(isOld))

  ok(script('remove-old-model.mjs'))
  assert.deepEqual(await everything(), before, 'the dry run wrote something')

  ok(script('remove-old-model.mjs', '--apply'))
  const expected = Object.fromEntries(Object.entries(before).filter(([path]) => !isOld(path)))
  for (const [path, data] of Object.entries(expected)) if (path.startsWith('userProfileData/')) delete data.lastActive
  assert.deepEqual(await everything(), expected)
  ok(script('migrate.mjs', '--verify'))
  assert.match(ok(script('migrate.mjs', '--recount-titles')), /0 users changed/)
  assert.match(ok(script('remove-old-model.mjs', '--apply')), /done, 0 writes/)
})

test('refuses before the migration and after a reverse', async () => {
  for (const setup of [[], ['--apply', '--reverse']]) {
    for (const mode of setup) ok(script('migrate.mjs', mode))
    const before = await everything()
    const r = script('remove-old-model.mjs', '--apply')
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /may still be the real one/)
    assert.deepEqual(await everything(), before)
  }
})

test('refuses when an old pair was never migrated', async () => {
  ok(script('migrate.mjs', '--apply'))
  await db.doc('userProfileData/u05/friends/u11').set({ friendUID: 'u11', date: 1 })
  const before = await everything()
  const r = script('remove-old-model.mjs', '--apply')
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /1 old pairs were never migrated/)
  assert.deepEqual(await everything(), before)
})
