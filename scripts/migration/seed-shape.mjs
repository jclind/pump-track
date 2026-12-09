// Seeds the emulator with prod-shaped data, including every odd state the
// backend overhaul plan (§5.2) lists and the half-written ones 1.9.x
// callables can leave. Emulator only. Run on an empty emulator.
import { init, OLD, isProd, die } from './lib.mjs'
if (isProd) die('seed-shape.mjs is emulator only')
const { db } = init({ writes: true })
const DAY = 86400000
const T0 = Date.UTC(2026, 0, 1)
const users = Array.from({ length: 15 }, (_, i) => `u${String(i + 1).padStart(2, '0')}`)
const w = []
const set = (path, data) => w.push([path, data])
const rel = (uid, kind, other, date) => set(`userProfileData/${uid}/${OLD[kind]}/${other}`, { friendUID: other, friendUsername: `${other}name`, date })

for (const [i, u] of users.entries()) {
  const p = { createdAt: T0 + i * DAY, displayName: `User ${u}`, photoUrl: '', username: `${u}name`,
    totalWorkouts: 0, totalExercises: 0, lastActive: T0 + (i + 30) * DAY }
  if (u === 'u13') delete p.username                       // profile without username
  if (u === 'u14') delete p.lastActive                     // lastActive missing
  if (u === 'u15') p.username = 'u15old'                   // name released by a direct setUsername call
  set(`userProfileData/${u}`, p)
  if (u !== 'u15') set(`usernames/${u}name`, { uid: u })
}
set('usernames/u15new', { uid: 'u15' })
set('usernames/orphanname', { uid: 'nouser' })             // setUsername ran, profile write never did

// 1. normal friends, numFriends present
rel('u01', 'friends', 'u02', T0 + 40 * DAY); rel('u02', 'friends', 'u01', T0 + 40 * DAY)
// 2. one-sided friend doc (old removeFriend only removed a side that existed)
rel('u03', 'friends', 'u04', T0 + 41 * DAY)
// 3. normal pending
rel('u05', 'outgoing', 'u06', T0 + 42 * DAY); rel('u06', 'incoming', 'u05', T0 + 42 * DAY)
// 4. one-sided pending, outgoing only / incoming only
rel('u07', 'outgoing', 'u08', T0 + 43 * DAY)
rel('u12', 'incoming', 'u14', T0 + 43 * DAY)
// 5. opposite pending requests, u10's is earlier
rel('u09', 'outgoing', 'u10', T0 + 45 * DAY); rel('u10', 'incoming', 'u09', T0 + 45 * DAY)
rel('u10', 'outgoing', 'u09', T0 + 44 * DAY); rel('u09', 'incoming', 'u10', T0 + 44 * DAY)
// 6. self pair
rel('u11', 'friends', 'u11', T0 + 46 * DAY)
// 7. dangling uid
rel('u12', 'friends', 'ghost', T0 + 47 * DAY)
// 8. friends plus a stale pending request on the same pair (accepted wins)
rel('u01', 'friends', 'u03', T0 + 48 * DAY); rel('u03', 'friends', 'u01', T0 + 49 * DAY)
rel('u03', 'outgoing', 'u01', T0 + 47 * DAY)
// 9. friends where the two sides' dates differ (acceptedAt = earlier)
// (covered by 8)

// numFriends: right, wrong, missing
const extra = { u01: { numFriends: 2 }, u02: { numFriends: 1 }, u05: { numFriends: 3 } }
// Workouts: u01 has 3 (push, push, legs) with 5 exercises, u02 has 5 (pull)
// with 1 exercise each. Totals drifted from client-reported deltas.
extra.u01.totalWorkouts = 4; extra.u01.totalExercises = 9
const workouts = { u01: [['push', 2], ['push', 3], ['legs', 0]], u02: [['pull', 1], ['pull', 1], ['pull', 1], ['pull', 1], ['pull', 1]] }
for (const [u, list] of Object.entries(workouts)) {
  list.forEach(([name, n], wi) => {
    const id = `${u}w${wi}`
    set(`usersData/${u}/workouts/${id}`, { id, name, date: T0 + wi, exercises: [] })
    for (let e = 0; e < n; e++) {
      // A title with a dot must stay one key after the recount.
      const ex = u === 'u02' && wi === 0 ? 'db. press' : 'bench'
      set(`usersData/${u}/exercises/${id}e${e}`, { name: ex, workoutID: id, workoutDate: T0 + wi })
    }
  })
}
// Drifted title maps. u01's "legs" fell to 0 and is hidden though a legs
// workout exists. u02's "row" went below 0 with no workout left.
set('usersData/u01', { workoutTitles: { push: 1, legs: 0 }, exerciseTitles: { bench: 4 } })
set('usersData/u02', { workoutTitles: { pull: 5, row: -1 }, exerciseTitles: { bench: 4 } })

const batch = db.batch()
for (const [p, d] of w) batch.set(db.doc(p), d)
for (const [u, d] of Object.entries(extra)) batch.set(db.doc(`userProfileData/${u}`), d, { merge: true })
await batch.commit()
console.log(`seeded ${w.length} docs for ${users.length} users`)
