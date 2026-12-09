// Backup before the migration (backend overhaul plan, §5.1).
//
//   node scripts/migration/backup.mjs --out <dir> [--prod]
//
// Dumps every doc under the collections below, subcollections included, to
// <dir>/<collection>.json, plus <dir>/counts.json (per uid: workouts,
// exercises, maxExercisesPerWorkout, for migrate.mjs --verify --counts) and
// <dir>/manifest.json (the --prod writers check its time). Read-only.
// Keep the folder outside any repo: it holds user data.
import { mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { init, option, die, encode } from './lib.mjs'

const COLLECTIONS = ['userProfileData', 'usernames', 'friendRequestEmailLog', 'usersData',
  'friendships', 'friendshipMigrations', 'migrationState']
const out = option('--out')
if (!out) die('pass --out <dir>')
if (existsSync(out) && readdirSync(out).length) die(`${out} is not empty`)
const { db, projectId } = init({ writes: false })
const startedAt = new Date().toISOString()

// Walks a collection with listDocuments, so a parent doc that doesn't exist
// (usersData/{uid} with only subcollections) still has its children dumped.
const dump = async (coll, docs) => {
  for (const ref of await coll.listDocuments()) {
    const snap = await ref.get()
    if (snap.exists) docs.push({ path: ref.path, data: encode(snap.data()) })
    for (const sub of await ref.listCollections()) await dump(sub, docs)
  }
}

mkdirSync(out, { recursive: true })
const sizes = {}
const all = {}
for (const c of COLLECTIONS) {
  const docs = []
  await dump(db.collection(c), docs)
  all[c] = docs
  sizes[c] = docs.length
  writeFileSync(join(out, `${c}.json`), JSON.stringify(docs))
}

// counts.json: per uid with a profile.
const counts = {}
for (const p of all.userProfileData) {
  const parts = p.path.split('/')
  if (parts.length === 2) counts[parts[1]] = { workouts: 0, exercises: 0, maxExercisesPerWorkout: 0 }
}
const perWorkout = new Map()
for (const d of all.usersData) {
  const [, uid, sub] = d.path.split('/')
  if (!counts[uid] || d.path.split('/').length !== 4) continue
  if (sub === 'workouts') counts[uid].workouts++
  if (sub === 'exercises') {
    counts[uid].exercises++
    const key = `${uid}/${d.data.workoutID ?? ''}`
    perWorkout.set(key, (perWorkout.get(key) || 0) + 1)
  }
}
for (const [key, n] of perWorkout) {
  const uid = key.split('/')[0]
  counts[uid].maxExercisesPerWorkout = Math.max(counts[uid].maxExercisesPerWorkout, n)
}
writeFileSync(join(out, 'counts.json'), JSON.stringify(counts, null, 2))
writeFileSync(join(out, 'manifest.json'), JSON.stringify({
  projectId, startedAt, finishedAt: new Date().toISOString(), collections: COLLECTIONS, docs: sizes,
}, null, 2))
console.log(`backup of ${projectId} in ${out}:`, sizes, `counts for ${Object.keys(counts).length} users`)
process.exit(0)
