// clean-usernames.mjs on the emulator. `npm run test:migration` runs it.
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

const run = (...args) => {
  const r = spawnSync(process.execPath, ['scripts/migration/clean-usernames.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env: process.env })
  return { code: r.status, out: r.stdout + r.stderr }
}
const ok = r => { assert.equal(r.code, 0, r.out); return r.out }
const add = async (uid, username, totalWorkouts = 0, extra = {}) => {
  await db.doc(`usernames/${username}`).set({ uid })
  await db.doc(`userProfileData/${uid}`).set({ username, totalWorkouts, createdAt: 1, displayName: uid, ...extra })
}
const nameOf = async uid => (await db.doc(`userProfileData/${uid}`).get()).data().username
const ownerOf = async name => (await db.doc(`usernames/${name}`).get()).data()?.uid

beforeEach(async () => {
  const res = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  assert.ok(res.ok)
})

test('a dry run writes nothing, and shows names only when asked', async () => {
  await add('sam', 'samlee8070000')
  const out = ok(run())
  assert.match(out, /1 to rename, 0 of them with a number/)
  assert.doesNotMatch(out, /samlee/)
  assert.match(ok(run('--names')), /samlee8070000 -> samlee\n/)
  assert.equal(await nameOf('sam'), 'samlee8070000')
  assert.equal(await ownerOf('samlee'), undefined)
})

test('the busiest account gets the plain name, and old names still work', async () => {
  await add('quiet', 'samlee0000001', 0)
  await add('busy', 'samlee0000002', 40)
  await add('middle', 'samlee0000003', 3)
  // The dry run promises what the run does.
  assert.match(ok(run('--names')), /samlee0000001 -> samlee3\n/)
  assert.match(ok(run('--apply')), /3 renamed, 2 of them with a number/)
  assert.equal(await nameOf('busy'), 'samlee')
  assert.equal(await nameOf('middle'), 'samlee2')
  assert.equal(await nameOf('quiet'), 'samlee3')
  for (const [name, uid] of [['samlee', 'busy'], ['samlee0000002', 'busy'], ['samlee0000001', 'quiet']]) {
    assert.equal(await ownerOf(name), uid)
  }
  assert.match(ok(run('--apply')), /0 renamed/)
})

test('names already held, picked, or never made by sign-up are left alone', async () => {
  await add('owner', 'samlee')
  await add('sam', 'samlee8070000')
  await add('picked', 'year1234567', 0, { usernameChanges: 1 })
  await db.doc('usernames/orphan1234567').set({ uid: 'gone' })
  ok(run('--apply'))
  assert.equal(await nameOf('owner'), 'samlee')
  assert.equal(await ownerOf('samlee'), 'owner')
  assert.equal(await nameOf('sam'), 'samlee2')
  assert.equal(await nameOf('picked'), 'year1234567')
  assert.equal(await ownerOf('orphan'), undefined)
})

test('reserved, long and underscored names come out allowed', async () => {
  await add('a', 'user0000001')
  await add('b', `${'x'.repeat(50)}0000002`)
  await add('c', '_sam_0000003')
  ok(run('--apply'))
  assert.equal(await nameOf('a'), 'user2')
  assert.equal(await nameOf('b'), 'x'.repeat(22))
  assert.equal(await nameOf('c'), 'sam')
})

test('more than ten people with one name', async () => {
  for (let i = 0; i < 12; i++) await add(`u${i}`, `samlee${String(i).padStart(7, '0')}`)
  assert.match(ok(run('--apply')), /12 renamed, 11 of them/)
  assert.equal(await ownerOf('samlee12') !== undefined, true)
})

test("a profile whose name isn't its own is skipped and reported", async () => {
  await add('sam', 'samlee8070000')
  await db.doc('usernames/samlee8070000').set({ uid: 'other' })
  const r = run('--apply')
  assert.equal(r.code, 1)
  assert.match(r.out, /skipped 1/)
  assert.equal(await nameOf('sam'), 'samlee8070000')
})
