// Migration and rollback cases from row 10 of the backend overhaul plan.
// Each case clears the Firestore emulator, seeds it with seed-shape.mjs, and
// runs the scripts as a user would. `npm run test:migration` starts the
// emulator, runs this file, then scripts/migration/run-test.sh.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOST = process.env.FIRESTORE_EMULATOR_HOST
if (!HOST) throw new Error('FIRESTORE_EMULATOR_HOST is not set; run this through npm run test:migration')
process.env.GCLOUD_PROJECT ||= 'demo-pump-track'
const PROJECT = process.env.GCLOUD_PROJECT

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp } = require('firebase-admin/app')
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore')
initializeApp({ projectId: PROJECT })
const db = getFirestore()

const OLD = ['friends', 'incomingFriendRequests', 'outgoingFriendRequests']
const pair = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)

const script = (name, ...args) => {
  const r = spawnSync(process.execPath, [`scripts/migration/${name}`, ...args], { cwd: ROOT, encoding: 'utf8', env: process.env })
  return { code: r.status, out: r.stdout + r.stderr }
}
const migrate = (...args) => script('migrate.mjs', ...args)
const ok = r => { assert.equal(r.code, 0, r.out); return r.out }

const clear = async () => {
  const res = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
  assert.ok(res.ok, `clear failed: ${res.status}`)
}

// Every old subcollection doc and every profile, keyed by path.
const snapshotOld = async () => {
  const out = {}
  for (const p of (await db.collection('userProfileData').get()).docs) {
    out[p.ref.path] = p.data()
    for (const c of OLD) for (const d of (await p.ref.collection(c).get()).docs) out[d.ref.path] = d.data()
  }
  return out
}
const topLevel = async () => {
  const out = []
  for (const c of await db.listCollections()) for (const r of await c.listDocuments()) out.push(r.path)
  return out.sort()
}
const profile = async uid => (await db.doc(`userProfileData/${uid}`).get()).data()
const friendCount = async uid => (await db.collection(`userProfileData/${uid}/friends`).get()).size

// Adds a workout with n exercise docs and the title increments a new client
// writes in the same batch.
const addWorkout = async (uid, id, n) => {
  const b = db.batch()
  b.set(db.doc(`usersData/${uid}/workouts/${id}`), { id, name: 'push', date: Date.now(), exercises: [] })
  for (let i = 0; i < n; i++) b.set(db.doc(`usersData/${uid}/exercises/${id}e${i}`), { name: 'bench', workoutID: id })
  b.set(db.doc(`usersData/${uid}`), { workoutTitles: { push: FieldValue.increment(1) }, exerciseTitles: { bench: FieldValue.increment(n) } }, { merge: true })
  await b.commit()
}
const deleteWorkout = async (uid, id) => {
  const ws = await db.doc(`usersData/${uid}/workouts/${id}`).get()
  const es = await db.collection(`usersData/${uid}/exercises`).where('workoutID', '==', id).get()
  const titles = {}
  for (const e of es.docs) titles[e.data().name] = FieldValue.increment(-(es.docs.filter(x => x.data().name === e.data().name).length))
  const b = db.batch()
  b.delete(ws.ref)
  for (const e of es.docs) b.delete(e.ref)
  b.set(db.doc(`usersData/${uid}`), { workoutTitles: { [ws.data().name]: FieldValue.increment(-1) }, exerciseTitles: titles }, { merge: true })
  await b.commit()
}

beforeEach(async () => {
  await clear()
  ok(script('seed-shape.mjs'))
})

test('rollback before any migration changes nothing', async () => {
  const before = await snapshotOld()
  const docsBefore = await topLevel()
  const out = ok(migrate('--reverse'))
  assert.match(out, /0 writes besides migrationState/)
  assert.deepEqual(await snapshotOld(), before)
  const docsAfter = await topLevel()
  assert.deepEqual(docsAfter.filter(p => !docsBefore.includes(p)), ['migrationState/friendships'])
  assert.equal((await db.doc('migrationState/friendships').get()).data().lastRun, 'reverse')
})

test('rollback after a half-finished migration restores the old model exactly', async () => {
  const before = await snapshotOld()
  ok(migrate('--apply', '--stop-after', '2'))
  assert.equal((await db.collection('friendships').get()).size, 2)
  assert.equal((await db.collection('friendshipMigrations').get()).size, 2)
  const out = ok(migrate('--reverse'))
  assert.match(out, /2 writes besides migrationState/) // the two marker deletes
  const after = await snapshotOld()
  for (const [path, data] of Object.entries(before)) {
    if (path.split('/').length > 2) assert.deepEqual(after[path], data, path)
  }
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort())
  // No pair changed after the migration, so no user was touched and every
  // profile is as it was, numFriends included.
  for (const [path, data] of Object.entries(before)) if (path.split('/').length === 2) assert.deepEqual(after[path], data, path)
  assert.equal((await db.collection('friendshipMigrations').get()).size, 0)
})

// Old relation docs only, keyed by path (profiles change on --apply).
const relationDocs = async () => Object.fromEntries(Object.entries(await snapshotOld()).filter(([path]) => path.split('/').length > 2))

test('a reverse that stops during marker deletes reruns to the old model exactly', async () => {
  const before = await relationDocs()
  ok(migrate('--apply'))
  const markers = (await db.collection('friendshipMigrations').get()).size
  // No pair changed, so the reverse writes migrationState, then the markers.
  // Stop after the state and one marker delete.
  assert.match(ok(migrate('--reverse', '--stop-after', '2')), new RegExp(`stopped after 2 of ${markers + 1} writes`))
  assert.equal((await db.doc('migrationState/friendships').get()).data().lastRun, 'reverse')
  assert.equal((await db.collection('friendshipMigrations').get()).size, markers - 1)
  ok(migrate('--reverse'))
  assert.deepEqual(await relationDocs(), before)
  assert.equal((await db.collection('friendshipMigrations').get()).size, 0)
})

test('a reverse rerun after it stopped before numFriends fixes the counts', async () => {
  ok(migrate('--apply'))
  // A friendship made after cutover. The reverse writes its two friends docs
  // first, then numFriends. Stop after the friends docs.
  const at = Timestamp.fromMillis(Date.UTC(2026, 10, 1))
  await db.doc(`friendships/${pair('u11', 'u12')}`).set({ users: ['u11', 'u12'], requester: 'u11', recipient: 'u12', status: 'accepted', createdAt: at, acceptedAt: at })
  assert.match(ok(migrate('--reverse', '--stop-after', '2')), /stopped after 2 of/)
  assert.ok((await db.doc('userProfileData/u12/friends/u11').get()).exists)
  assert.notEqual((await profile('u12')).numFriends, await friendCount('u12'))
  ok(migrate('--reverse'))
  for (const uid of ['u11', 'u12']) assert.equal((await profile(uid)).numFriends, await friendCount(uid), uid)
})

test('forward run after a rollback rebuilds pairs changed during the rollback', async () => {
  ok(migrate('--apply'))
  // A live pair created and accepted after cutover.
  const live = db.doc(`friendships/${pair('u11', 'u12')}`)
  await live.set({ users: ['u11', 'u12'], requester: 'u11', recipient: 'u12', status: 'pending', createdAt: FieldValue.serverTimestamp() })
  await live.update({ status: 'accepted', acceptedAt: FieldValue.serverTimestamp() })
  ok(migrate('--reverse'))
  assert.ok((await db.doc('userProfileData/u11/friends/u12').get()).exists, 'reverse wrote the live pair to the old model')
  // During the rollback, old callables remove that friendship and send a
  // new request elsewhere.
  await db.doc('userProfileData/u11/friends/u12').delete()
  await db.doc('userProfileData/u12/friends/u11').delete()
  await db.doc('userProfileData/u02/outgoingFriendRequests/u04').set({ friendUID: 'u04', friendUsername: 'u04name', date: Date.now() })
  await db.doc('userProfileData/u04/incomingFriendRequests/u02').set({ friendUID: 'u02', friendUsername: 'u02name', date: Date.now() })
  // The old callables keep numFriends; set what they would.
  await db.doc('userProfileData/u11').update({ numFriends: 0 })
  await db.doc('userProfileData/u12').update({ numFriends: 0 })
  const out = ok(migrate('--apply'))
  assert.match(out, /rebuild after reverse: \d+ pair docs replaced, 1 deleted/)
  assert.equal((await live.get()).exists, false)
  const p = (await db.doc(`friendships/${pair('u02', 'u04')}`).get()).data()
  assert.equal(p.status, 'pending')
  assert.equal(p.requester, 'u02')
  ok(migrate('--verify'))
})

test('a rebuild recreates a leftover pending pair that became accepted, never updates it', async () => {
  ok(migrate('--apply'))
  // After cutover u14 sends u13 a request.
  const ref = db.doc(`friendships/${pair('u13', 'u14')}`)
  await ref.set({ users: ['u13', 'u14'], requester: 'u14', recipient: 'u13', status: 'pending', createdAt: FieldValue.serverTimestamp() })
  ok(migrate('--reverse'))
  const leftover = await ref.get()
  // During the rollback u13 accepts in the old app.
  await db.doc('userProfileData/u13/incomingFriendRequests/u14').delete()
  await db.doc('userProfileData/u14/outgoingFriendRequests/u13').delete()
  await db.doc('userProfileData/u13/friends/u14').set({ friendUID: 'u14', friendUsername: 'u14name', date: Date.now() })
  await db.doc('userProfileData/u14/friends/u13').set({ friendUID: 'u13', friendUsername: '', date: Date.now() })
  ok(migrate('--apply'))
  const after = await ref.get()
  assert.equal(after.data().status, 'accepted')
  // A new createTime means the doc went through a delete and a create. An
  // update from pending to accepted would keep the old createTime and give
  // onFriendshipWritten a pending-to-accepted change to email about.
  assert.ok(after.createTime.toMillis() > leftover.createTime.toMillis(), 'the pair doc was updated in place')
  assert.ok(after.createTime.isEqual(after.updateTime), 'the pair doc was written after its create')
  ok(migrate('--verify'))
})

test('--verify passes after remove-then-request-again on a migrated pair', async () => {
  ok(migrate('--apply'))
  const ref = db.doc(`friendships/${pair('u01', 'u02')}`)
  assert.equal((await ref.get()).data().status, 'accepted')
  await ref.delete()
  await ref.set({ users: ['u01', 'u02'], requester: 'u02', recipient: 'u01', status: 'pending', createdAt: FieldValue.serverTimestamp() })
  // The triggers would recount numFriends; this test runs without them.
  ok(migrate('--recount-profiles', '--uid', 'u01'))
  ok(migrate('--recount-profiles', '--uid', 'u02'))
  ok(migrate('--verify'))
})

test('--verify passes after a sign-up, and still catches a friend with no count', async () => {
  ok(migrate('--apply'))
  const now = Timestamp.now()
  await db.doc('usernames/newname').set({ uid: 'new' })
  await db.doc('userProfileData/new').set({ createdAt: Date.now(), displayName: 'New', photoUrl: '', username: 'newname', totalWorkouts: 0, totalExercises: 0, lastActive: Date.now(), lastActiveAt: now })
  ok(migrate('--verify'))
  await db.doc('userProfileData/u01').update({ numFriends: FieldValue.delete() })
  const r = migrate('--verify')
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /numFriends/)
})

test('--verify passes with a workout saved during the window', async () => {
  ok(migrate('--apply'))
  const dir = mkdtempSync(join(tmpdir(), 'pump-backup-'))
  try {
    ok(script('backup.mjs', '--out', join(dir, 'b')))
    const counts = join(dir, 'b', 'counts.json')
    await addWorkout('u01', 'late', 3)
    await deleteWorkout('u02', 'u02w1')
    ok(migrate('--recount-profiles', '--totals-only'))
    ok(migrate('--verify', '--counts', counts, '--allow-drop', '3'))
    // Four deleted workouts since the backup is more than the allowed 3.
    for (const id of ['u02w2', 'u02w3', 'u02w4']) await deleteWorkout('u02', id)
    ok(migrate('--recount-profiles', '--totals-only'))
    const r = migrate('--verify', '--counts', counts, '--allow-drop', '3')
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /workouts [0-9a-f]{8}: 1 vs backup 5, allowed drop 3/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('title drift is recounted', async () => {
  ok(migrate('--apply'))
  const u01 = (await db.doc('usersData/u01').get()).data()
  assert.deepEqual(u01.workoutTitles, { push: 2, legs: 1 })
  assert.deepEqual(u01.exerciseTitles, { bench: 5 })
  const u02 = (await db.doc('usersData/u02').get()).data()
  assert.deepEqual(u02.workoutTitles, { pull: 5 })
  assert.deepEqual(u02.exerciseTitles, { 'db. press': 1, bench: 4 })
  // --recount-titles --uid repairs one user's drift later.
  await db.doc('usersData/u01').set({ workoutTitles: { push: 7 } }, { merge: true })
  assert.match(ok(migrate('--recount-titles', '--uid', 'u01')), /1 users changed/)
  assert.deepEqual((await db.doc('usersData/u01').get()).data().workoutTitles, { push: 2, legs: 1 })
})

test('title recount keys on the normalized title', async () => {
  // An older app saved names without normalizing them.
  await db.doc('usersData/u01/workouts/u01w0').update({ name: 'Push ' })
  await db.doc('usersData/u01/exercises/u01w0e0').update({ name: ' Bench' })
  ok(migrate('--apply'))
  const u01 = (await db.doc('usersData/u01').get()).data()
  assert.deepEqual(u01.workoutTitles, { push: 2, legs: 1 })
  assert.deepEqual(u01.exerciseTitles, { bench: 5 })
  ok(migrate('--verify'))
})

test('--recount-profiles --uid touches one profile', async () => {
  const u02 = await profile('u02')
  ok(migrate('--recount-profiles', '--uid', 'u01'))
  const u01 = await profile('u01')
  assert.equal(u01.totalWorkouts, 3)
  assert.equal(u01.totalExercises, 5)
  assert.equal(u01.numFriends, 0) // no friendships docs yet
  assert.deepEqual(await profile('u02'), u02)
})

test('--totals-only leaves numFriends', async () => {
  const u01 = await profile('u01')
  assert.equal(u01.numFriends, 2)
  ok(migrate('--recount-profiles', '--totals-only'))
  const after = await profile('u01')
  assert.equal(after.numFriends, 2)
  assert.equal(after.totalWorkouts, 3)
  assert.equal(after.totalExercises, 5)
  assert.equal(await friendCount('u01'), 2)
})

test('--recount-profiles needs --totals-only after a reverse', async () => {
  ok(migrate('--apply'))
  ok(migrate('--reverse'))
  // During the rollback u01 and u02 unfriend in the old app.
  await db.doc('userProfileData/u01/friends/u02').delete()
  await db.doc('userProfileData/u02/friends/u01').delete()
  await db.doc('userProfileData/u02').update({ numFriends: 0 })
  for (const args of [[], ['--uid', 'u02']]) {
    const r = migrate('--recount-profiles', ...args)
    assert.equal(r.code, 2, r.out)
    assert.match(r.out, /Pass --totals-only/)
  }
  ok(migrate('--recount-profiles', '--totals-only'))
  assert.equal((await profile('u02')).numFriends, 0)
})

test('a uid may own two names, if its profile holds one of them', async () => {
  await db.doc('usernames/u01second').set({ uid: 'u01' })
  assert.doesNotMatch(ok(migrate('--dry-run')), /needs a manual fix/)
  ok(migrate('--apply'))
  ok(migrate('--verify'))
  await db.doc('userProfileData/u01').update({ username: 'nobodys' })
  assert.match(ok(migrate('--dry-run')), /profile username needs a manual fix: 1 \[/)
  assert.equal(migrate('--verify').code, 1)
})

test('--apply keeps a lastActiveAt written after it loaded the profiles', async () => {
  // u14 has neither lastActive nor lastActiveAt, so --apply backfills it.
  const child = spawn(process.execPath, ['scripts/migration/migrate.mjs', '--apply', '--pause-before-profiles'], { cwd: ROOT, env: process.env })
  let out = ''
  child.stderr.on('data', d => { out += d })
  const exited = new Promise(resolve => child.on('exit', resolve))
  await new Promise((resolve, reject) => {
    child.stdout.on('data', d => { out += d; if (out.includes('paused before profiles')) resolve() })
    child.on('exit', () => reject(new Error(out)))
  })
  // A 1.9.x updateActivity write lands while the migration runs.
  const fresh = Timestamp.fromMillis(Date.UTC(2026, 11, 1))
  await db.doc('userProfileData/u14').update({ lastActiveAt: fresh })
  child.stdin.end('\n')
  assert.equal(await exited, 0, out)
  assert.ok((await profile('u14')).lastActiveAt.isEqual(fresh), 'the backfill overwrote a fresh lastActiveAt')
  // u13 had lastActive and no lastActiveAt, and still gets the backfill.
  assert.equal((await profile('u13')).lastActiveAt.toMillis(), (await profile('u13')).lastActive)
})

test('rerun of --apply writes 0', async () => {
  ok(migrate('--apply'))
  assert.match(ok(migrate('--apply')), /^0 writes \(/m)
  assert.match(ok(migrate('--dry-run')), /^0 writes \(/m)
})

test('--prod refuses every mode that needs the old model', () => {
  for (const mode of ['--dry-run', '--apply', '--reverse', '--reverse-dry-run']) {
    const r = migrate(mode, '--prod')
    assert.equal(r.code, 2)
    assert.match(r.out, /the old friend model was removed/)
  }
})

test('--prod refuses to write without a fresh backup', () => {
  const env = { ...process.env }
  delete env.FIRESTORE_EMULATOR_HOST
  const r = spawnSync(process.execPath, ['scripts/migration/migrate.mjs', '--recount-titles', '--prod', '--project', 'demo-pump-track'], { cwd: ROOT, encoding: 'utf8', env })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /need --backup/)
})

test('seed-shape.mjs refuses --prod', () => {
  const env = { ...process.env }
  delete env.FIRESTORE_EMULATOR_HOST
  const r = spawnSync(process.execPath, ['scripts/migration/seed-shape.mjs', '--prod', '--project', 'demo-pump-track'], { cwd: ROOT, encoding: 'utf8', env })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /emulator only/)
})

test('backup, load-backup, and restore round trip', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pump-backup-'))
  try {
    ok(script('backup.mjs', '--out', join(dir, 'b')))
    const before = await snapshotOld()
    await db.doc('userProfileData/u01').update({ displayName: 'changed' })
    await db.doc('usernames/u01name').delete()
    ok(script('restore.mjs', join(dir, 'b'), '--only', 'userProfileData,usernames'))
    assert.deepEqual(await snapshotOld(), before)
    assert.equal((await db.doc('usernames/u01name').get()).data().uid, 'u01')
    await clear()
    ok(script('load-backup.mjs', join(dir, 'b')))
    assert.deepEqual(await snapshotOld(), before)
    assert.equal((await db.collection('usersData/u02/exercises').get()).size, 5)
    assert.deepEqual((await db.doc('usersData/u01').get()).data().workoutTitles, { push: 1, legs: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
