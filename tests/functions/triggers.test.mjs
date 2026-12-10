// Trigger tests, ported from the prototype's spike/triggers.test.mjs with the
// names kept, plus the cases row 7 of the backend overhaul plan adds. The
// tests write with the Admin SDK and the real triggers run in the Functions
// emulator. Some cases call the exported handlers directly to replay an event.
// `npm run test:functions` builds functions/ and starts the emulators.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('no emulator hosts set; run this through npm run test:functions')
}
process.env.GCLOUD_PROJECT ||= 'demo-pump-track'

// firebase-admin is a dependency of functions/, not of the app. Loading the
// built functions runs initializeApp() and gives the plain handlers.
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { getFirestore, FieldValue } = require('firebase-admin/firestore')
const { getAuth } = require('firebase-admin/auth')
const fns = require('./lib/index.js')
const db = getFirestore()
const auth = getAuth()

const sleep = ms => new Promise(r => setTimeout(r, ms))
// Polls fn until it returns { ok: true } or the time runs out.
const until = async (fn, ms = 120000) => {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last.ok) return last
    await sleep(250)
  }
  return last
}
// Every uid starts with t- so other test files' docs don't affect settle().
const USERS = ['t-a', 't-b', 't-c', 't-d', 't-e', 't-f', 't-h', 't-i', 't-s', 't-t',
  't-v', 't-w', 't-x', 't-y', 't-z']
// Has a profile but no Auth user, like a user deleted from Auth.
const GONE = 't-g'
const pair = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)
const email = uid => `${uid}@example.com`
const mails = async (pred = () => true) =>
  (await db.collection('outbox').get()).docs.map(d => d.data()).filter(pred)
const mailCount = async pred => (await mails(pred)).length
// Matches mail to any of these uids, so other test files' mail doesn't count.
const to = (...uids) => m => uids.includes(m.to[0]?.replace(/@example\.com$/, ''))
const profile = async uid => (await db.doc(`userProfileData/${uid}`).get()).data()
// Waits until the outbox and these tests' profiles stop changing for 1.5 s.
const settle = async () => {
  let prev = ''
  for (let i = 0; i < 80; i++) {
    const profiles = await Promise.all([...USERS, GONE].map(profile))
    const snap = JSON.stringify([(await db.collection('outbox').get()).size, profiles])
    if (snap === prev) return
    prev = snap
    await sleep(1500)
  }
}

before(async () => {
  for (const u of USERS) {
    await auth.createUser({ uid: u, email: email(u), displayName: `User ${u}` }).catch(() => {})
  }
  for (const u of [...USERS, GONE]) {
    await db.doc(`userProfileData/${u}`).set({ createdAt: 1, displayName: u, photoUrl: '',
      username: `${u}name`, totalWorkouts: 0, totalExercises: 0, lastActive: 1 })
  }
})

const req = (from, to, extra = {}) => ({ users: [from, to].sort(), requester: from, recipient: to,
  status: 'pending', createdAt: FieldValue.serverTimestamp(), ...extra })

test('send, cancel, send, cancel, send: one request email', async () => {
  const ref = db.doc(`friendships/${pair('t-a', 't-b')}`)
  for (let i = 0; i < 3; i++) {
    await ref.set(req('t-a', 't-b')); await sleep(1500)
    if (i < 2) { await ref.delete(); await sleep(1500) }
  }
  await settle()
  assert.equal(await mailCount(m => m.to[0] === email('t-b')), 1)
})

test('accept: one accepted email to requester, numFriends 1 on both sides', async () => {
  const ref = db.doc(`friendships/${pair('t-a', 't-b')}`)
  await ref.update({ status: 'accepted', acceptedAt: FieldValue.serverTimestamp() })
  const r = await until(async () => {
    const [a, b] = await Promise.all([profile('t-a'), profile('t-b')])
    const n = await mailCount(m => m.to[0] === email('t-a'))
    return { ok: a.numFriends === 1 && b.numFriends === 1 && n === 1, a: a.numFriends, b: b.numFriends, n }
  })
  assert.ok(r.ok, JSON.stringify(r))
  await settle()
  assert.equal(await mailCount(m => m.to[0] === email('t-a')), 1)
  // processOutbox picked it up. Its emulator transport sends nothing.
  const sent = await until(async () => {
    const [mail] = await mails(m => m.to[0] === email('t-a'))
    return { ok: mail.delivery?.state === 'SUCCESS', delivery: mail.delivery }
  }, 30000)
  assert.ok(sent.ok, JSON.stringify(sent))
})

test('remove: numFriends 0 on both sides', async () => {
  await db.doc(`friendships/${pair('t-a', 't-b')}`).delete()
  const r = await until(async () => {
    const [a, b] = await Promise.all([profile('t-a'), profile('t-b')])
    return { ok: a.numFriends === 0 && b.numFriends === 0, a: a.numFriends, b: b.numFriends }
  })
  assert.ok(r.ok, JSON.stringify(r))
})

// Was "migrated docs send nothing but still count" in the prototype, which
// skipped the accepted email on migrated docs. Now `migrated` only suppresses
// the request email.
test('migrated pending then accepted sends one accepted email', async () => {
  const start = await mailCount(to('t-a', 't-c', 't-d'))
  await db.doc(`friendships/${pair('t-a', 't-c')}`).set(req('t-a', 't-c', { status: 'accepted', migrated: true }))
  const ref = db.doc(`friendships/${pair('t-d', 't-c')}`)
  await ref.set(req('t-d', 't-c', { migrated: true }))
  const r = await until(async () => ({ ok: (await profile('t-c')).numFriends === 1 }))
  assert.ok(r.ok, 'migrated accepted pair counts')
  await settle()
  assert.equal(await mailCount(to('t-a', 't-c', 't-d')), start, 'migrated docs send no request email')

  await ref.update({ status: 'accepted', acceptedAt: FieldValue.serverTimestamp() })
  const r2 = await until(async () => ({ ok: (await profile('t-c')).numFriends === 2 }))
  assert.ok(r2.ok, 't-c numFriends 2')
  await settle()
  const toD = await mails(m => m.to[0] === email('t-d'))
  assert.equal(toD.length, 1)
  assert.equal(toD[0].message.subject, 'Friend Request Accepted')
  assert.equal(await mailCount(to('t-a', 't-c', 't-d')), start + 1)
  assert.equal((await profile('t-d')).numFriends, 1)
})

test('same event handled twice sends one email (direct handler call)', async () => {
  const start = await mailCount(to('t-d', 't-e'))
  const pending = { users: ['t-d', 't-e'], requester: 't-d', recipient: 't-e', status: 'pending' }
  await fns.handleFriendshipChange('dup-request', undefined, pending)
  await fns.handleFriendshipChange('dup-request', undefined, pending)
  const accepted = { ...pending, status: 'accepted' }
  await fns.handleFriendshipChange('dup-accept', pending, accepted)
  await fns.handleFriendshipChange('dup-accept', pending, accepted)
  assert.equal(await mailCount(to('t-d', 't-e')) - start, 2)
})

test('rapid accept then remove, 10 rounds: numFriends ends at 0', async () => {
  const ref = db.doc(`friendships/${pair('t-d', 't-b')}`)
  for (let i = 0; i < 10; i++) {
    await ref.set(req('t-d', 't-b'))
    await ref.update({ status: 'accepted', acceptedAt: FieldValue.serverTimestamp() })
    await ref.delete()
  }
  await settle()
  // t-d keeps the migrated pair with t-c from the case above.
  assert.equal((await profile('t-d')).numFriends, 1)
  assert.equal((await profile('t-b')).numFriends ?? 0, 0)
})

test('accept with the requester deleted from Auth: both counts updated, no outbox doc, no throw', async () => {
  const ref = db.doc(`friendships/${pair(GONE, 't-f')}`)
  const pending = { users: [GONE, 't-f'].sort(), requester: GONE, recipient: 't-f', status: 'pending' }
  // Through the real trigger: the request email's getUser fails, nothing retries forever.
  await ref.set({ ...pending, createdAt: FieldValue.serverTimestamp() })
  await sleep(1500)
  await ref.update({ status: 'accepted', acceptedAt: FieldValue.serverTimestamp() })
  const r = await until(async () => {
    const [g, f] = await Promise.all([profile(GONE), profile('t-f')])
    return { ok: g.numFriends === 1 && f.numFriends === 1, g: g.numFriends, f: f.numFriends }
  })
  assert.ok(r.ok, JSON.stringify(r))
  // The same accept replayed directly: auth/user-not-found is logged, not thrown.
  await fns.handleFriendshipChange('gone-accept', pending, { ...pending, status: 'accepted' })
  assert.equal((await db.doc('outbox/gone-accept').get()).exists, false)
  await settle()
  assert.equal(await mailCount(m => m.to[0] === email('t-f') || m.to[0] === email(GONE)), 0)
  assert.equal((await profile(GONE)).numFriends, 1)
  assert.equal((await profile('t-f')).numFriends, 1)
})

test('older account with its username only in usernames: the email links to that name', async () => {
  // t-v's profile has no username; the usernames doc is the only record.
  await db.doc('userProfileData/t-v').update({ username: FieldValue.delete() })
  await db.doc('usernames/legacyv').set({ uid: 't-v' })
  const pending = { users: ['t-v', 't-w'], requester: 't-w', recipient: 't-v', status: 'pending' }
  await fns.handleFriendshipChange('legacy-username', pending, { ...pending, status: 'accepted' }, async () => {})
  const mail = await db.doc('outbox/legacy-username').get()
  assert.ok(mail.exists)
  assert.equal(mail.data().to[0], email('t-w'))
  assert.match(mail.data().message.html, /\/user\/legacyv"/)
})

test('recount error is rethrown after the email step', async () => {
  const pending = { users: ['t-h', 't-i'], requester: 't-h', recipient: 't-i', status: 'pending' }
  // The accepted pair doc exists, as it would on a real retry. Its own
  // trigger recounts, so wait for that, then zero the counts by hand. Only a
  // recount in the replay below can bring them back to 1.
  await db.doc(`friendships/${pair('t-h', 't-i')}`).set({ ...pending, status: 'accepted' })
  await until(async () => ({ ok: (await profile('t-h')).numFriends === 1 && (await profile('t-i')).numFriends === 1 }))
  await settle()
  await Promise.all(['t-h', 't-i'].map(u => db.doc(`userProfileData/${u}`).update({ numFriends: 0 })))
  const failing = async () => { throw new Error('recount failed') }
  await assert.rejects(
    fns.handleFriendshipChange('recount-error', pending, { ...pending, status: 'accepted' }, failing),
    /recount failed/)
  const mail = await db.doc('outbox/recount-error').get()
  assert.ok(mail.exists, 'the accepted email was queued before the rethrow')
  assert.equal(mail.data().to[0], email('t-h'))
  // The retry recounts and finds the outbox doc, so it sends nothing twice.
  await fns.handleFriendshipChange('recount-error', pending, { ...pending, status: 'accepted' })
  assert.equal(await mailCount(m => m.to[0] === email('t-h')), 1)
  assert.equal((await profile('t-h')).numFriends, 1)
  assert.equal((await profile('t-i')).numFriends, 1)
})

test('event older than 2 h dropped with a log line', async () => {
  // A profile whose totals disagree with its (empty) workouts. A handled event
  // would fix them, so unchanged totals show the event was dropped.
  await db.doc('userProfileData/t-s').update({ totalWorkouts: 99, totalExercises: 99 })
  const lines = []
  const write = process.stderr.write
  // Capture the log lines instead of printing them.
  process.stderr.write = chunk => { lines.push(String(chunk)); return true }
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000 - 60000).toISOString()
  try {
    await fns.onWorkoutWritten.run({ id: 'stale-1', time: old, params: { uid: 't-s', workoutId: 'w' } })
    await fns.onExerciseCreated.run({ id: 'stale-2', time: old, params: { uid: 't-s', exerciseId: 'e' } })
    await fns.onFriendshipWritten.run({ id: 'stale-3', time: old, params: { pairId: 'x' } })
  } finally {
    process.stderr.write = write
  }
  assert.deepEqual([(await profile('t-s')).totalWorkouts, (await profile('t-s')).totalExercises], [99, 99])
  const logged = lines.filter(l => l.includes('dropped stale event')).map(l => JSON.parse(l))
  assert.deepEqual(logged.map(l => l.id), ['stale-1', 'stale-2', 'stale-3'])
  assert.equal(logged[0].severity, 'ERROR')
  assert.ok(logged[0].ageMs > 2 * 60 * 60 * 1000)
  // A fresh event through the same handler does the recount.
  await fns.onWorkoutWritten.run({ id: 'fresh-1', time: new Date().toISOString(), params: { uid: 't-s', workoutId: 'w' } })
  assert.deepEqual([(await profile('t-s')).totalWorkouts, (await profile('t-s')).totalExercises], [0, 0])
})

test('event with a missing or unparseable time is dropped as stale with a log line', async () => {
  const lines = []
  const write = process.stderr.write
  process.stderr.write = chunk => { lines.push(String(chunk)); return true }
  let results
  try {
    results = [
      fns.isStaleEvent({ id: 'no-time' }),
      fns.isStaleEvent({ id: 'bad-time', time: 'not a date' }),
      fns.isStaleEvent({ id: 'fresh', time: new Date().toISOString() }),
    ]
  } finally {
    process.stderr.write = write
  }
  assert.deepEqual(results, [true, true, false])
  const logged = lines.filter(l => l.includes('dropped event with no usable time')).map(l => JSON.parse(l))
  assert.deepEqual(logged.map(l => l.id), ['no-time', 'bad-time'])
  assert.equal(logged[0].severity, 'ERROR')
})

// Same shape as tracker.ts importWorkouts + commitInChunks: workout doc, then
// its exercise docs, 450 writes per batch, batches committed in order.
const importLike = async (uid, nWorkouts, perWorkout, pauseMs = 0, splitOnWorkout = false) => {
  const writes = []
  for (let w = 0; w < nWorkouts; w++) {
    const id = `${uid}-w${w}`
    writes.push([db.doc(`usersData/${uid}/workouts/${id}`), { id, name: 'push', date: w, exercises: [] }])
    for (let e = 0; e < perWorkout; e++) {
      writes.push([db.doc(`usersData/${uid}/exercises/${id}-e${e}`), { name: 'bench', workoutID: id, workoutDate: w, index: e }])
    }
  }
  // splitOnWorkout: the fix, never split a workout from its exercises.
  const chunks = []
  let cur = []
  for (const w of writes) {
    const isWorkout = w[0].path.includes('/workouts/')
    if (cur.length >= 450 || (splitOnWorkout && isWorkout && cur.length + 1 + perWorkout > 450)) { chunks.push(cur); cur = [] }
    cur.push(w)
  }
  if (cur.length) chunks.push(cur)
  for (const [i, c] of chunks.entries()) {
    if (i > 0 && pauseMs) await sleep(pauseMs)
    const b = db.batch()
    c.forEach(([r, d]) => b.set(r, d))
    await b.commit()
  }
  return writes.length
}
const totals = async uid => { const d = await profile(uid); return [d.totalWorkouts, d.totalExercises] }
// Waits for the expected totals, then for the triggers to go quiet, and
// returns what the profile holds at the end.
const settledTotals = async (uid, expected) => {
  await until(async () => ({ ok: JSON.stringify(await totals(uid)) === JSON.stringify(expected) }))
  await settle()
  return totals(uid)
}
const exerciseCount = async uid => (await db.collection(`usersData/${uid}/exercises`).count().get()).data().count

test('import of 50 workouts x 10 exercises (550 writes, 2 chunks) settles exact', async () => {
  await importLike('t-w', 50, 10)
  assert.deepEqual(await settledTotals('t-w', [50, 500]), [50, 500])
})

test('import of 41 x 10 (451 writes: last chunk holds one exercise doc only)', async () => {
  await importLike('t-x', 41, 10)
  assert.deepEqual(await settledTotals('t-x', [41, 410]), [41, 410])
})

// Old tabs' updateExercise: updateDoc(workout), then getDoc, then setDoc or
// deleteDoc on the exercise doc. The exercise triggers make both exact.
test('updateExercise shape: workout doc updated first, exercise doc created after', async () => {
  const id = 't-x-w0'
  await db.doc(`usersData/t-x/workouts/${id}`).update({ exercises: [{ id: 'new' }] })
  await sleep(200)
  await db.doc(`usersData/t-x/exercises/${id}-new`).set({ name: 'row', workoutID: id })
  assert.equal(await exerciseCount('t-x'), 411)
  assert.deepEqual(await settledTotals('t-x', [41, 411]), [41, 411])

  await db.doc(`usersData/t-x/workouts/${id}`).update({ exercises: [] })
  await sleep(200)
  await db.doc(`usersData/t-x/exercises/${id}-new`).delete()
  assert.deepEqual(await settledTotals('t-x', [41, 410]), [41, 410])
})

test('import 41 x 10 with a 3 s gap between chunks (slow phone network)', async () => {
  await importLike('t-y', 41, 10, 3000)
  assert.deepEqual(await settledTotals('t-y', [41, 410]), [41, 410])
})

test('FIX: same slow import, chunks split on workout boundaries', async () => {
  await importLike('t-z', 41, 10, 3000, true)
  assert.deepEqual(await settledTotals('t-z', [41, 410]), [41, 410])
})

test('FIX: edit as one batch (workout doc + exercise doc)', async () => {
  await importLike('t-v', 2, 3)
  assert.deepEqual(await settledTotals('t-v', [2, 6]), [2, 6])
  const b = db.batch()
  b.update(db.doc('usersData/t-v/workouts/t-v-w0'), { exercises: [{ id: 'new' }] })
  b.set(db.doc('usersData/t-v/exercises/t-v-w0-new'), { name: 'row', workoutID: 't-v-w0' })
  await b.commit()
  assert.deepEqual(await settledTotals('t-v', [2, 7]), [2, 7])
})

test('deleteWorkout shape (one batch): totals drop', async () => {
  const b = db.batch()
  b.delete(db.doc('usersData/t-v/workouts/t-v-w1'))
  for (let e = 0; e < 3; e++) b.delete(db.doc(`usersData/t-v/exercises/t-v-w1-e${e}`))
  await b.commit()
  assert.deepEqual(await settledTotals('t-v', [1, 4]), [1, 4])
})

test('10-exercise workout save settles exact', async () => {
  // One new-client batch: the workout doc and 10 exercise docs fire 11
  // recount transactions on one profile doc.
  const b = db.batch()
  b.set(db.doc('usersData/t-t/workouts/t-t-w0'), { id: 't-t-w0', name: 'push', date: 1, exercises: [] })
  for (let e = 0; e < 10; e++) {
    b.set(db.doc(`usersData/t-t/exercises/t-t-w0-e${e}`), { name: 'bench', workoutID: 't-t-w0', index: e })
  }
  await b.commit()
  assert.deepEqual(await settledTotals('t-t', [1, 10]), [1, 10])
})
