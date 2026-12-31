// Deletes what's left of the old friend model (backend overhaul plan, row 15).
//
//   node scripts/migration/remove-old-model.mjs                    # dry run
//   node scripts/migration/remove-old-model.mjs --apply [--backup <dir>]
//
// The old friends, incomingFriendRequests, and outgoingFriendRequests docs,
// the lastActive field on profiles, friendshipMigrations, and migrationState.
// After it, the friendship rollback can't run. friendships, usernames,
// workouts, and the rest of each profile are never touched.
//
// Emulator by default. --prod targets the real project (see lib.mjs), and a
// --prod --apply needs a fresh backup that holds every doc it changes.
import { init, flag, option, die, isProd, FieldValue, pairId, hash, OLD, readBackup } from './lib.mjs'

const apply = flag('--apply')
const { db } = init({ writes: apply })
const STATE = 'migrationState/friendships'

const old = [] // {uid, other, kind, ref}
const lastActive = [] // profiles that still have the field
const profiles = new Set()
// listDocuments also finds a deleted profile that left subcollections behind.
for (const ref of await db.collection('userProfileData').listDocuments()) {
  const snap = await ref.get()
  if (snap.exists) profiles.add(ref.id)
  if (snap.data()?.lastActive !== undefined) lastActive.push({ ref, stamped: !!snap.data().lastActiveAt })
  for (const [kind, coll] of Object.entries(OLD)) {
    for (const d of await ref.collection(coll).listDocuments()) old.push({ uid: ref.id, other: d.id, kind, ref: d })
  }
}
const markers = await db.collection('friendshipMigrations').listDocuments()
const pairs = new Set((await db.collection('friendships').listDocuments()).map(d => d.id))
const state = await db.doc(STATE).get()

// The state doc goes last, so it's there on a rerun of a run that stopped.
if (old.length && state.data()?.lastRun !== 'apply') {
  die(`migrationState says ${state.data()?.lastRun ?? 'nothing'}, not apply, so the old model may still be the real one. Nothing deleted.`, 1)
}
const marked = new Set(markers.map(m => m.id))
const lost = new Set()
for (const r of old) {
  if (r.uid === r.other || !profiles.has(r.uid) || !profiles.has(r.other)) continue
  const id = pairId(r.uid, r.other)
  if (!marked.has(id) && !pairs.has(id)) lost.add(hash(id))
}
if (lost.size) die(`${lost.size} old pairs were never migrated: ${[...lost].join(' ')}. Nothing deleted.`, 1)
const unstamped = lastActive.filter(p => !p.stamped)
if (unstamped.length) die(`${unstamped.length} profiles have lastActive and no lastActiveAt. Nothing deleted.`, 1)

const tally = kind => old.filter(r => r.kind === kind).length
console.log(`${apply ? '--apply' : 'dry run'}: ${tally('friends')} friends, ${tally('incoming')} incoming, ${tally('outgoing')} outgoing, `
  + `${lastActive.length} lastActive fields, ${markers.length} markers, ${state.exists ? 1 : 0} migrationState. ${pairs.size} friendships stay.`)
if (!apply) process.exit(0)

if (isProd) {
  const saved = new Set(Object.values(readBackup(option('--backup')).docs).flat().map(d => d.path))
  const touched = [...old.map(r => r.ref), ...lastActive.map(p => p.ref), ...markers, ...(state.exists ? [state.ref] : [])]
  const missing = touched.filter(ref => !saved.has(ref.path))
  if (missing.length) die(`${missing.length} docs to change aren't in the backup. Take a new one. Nothing deleted.`, 1)
}

// Old docs first, markers after them, so a run that stops can be run again.
const steps = [
  ...old.map(r => b => b.delete(r.ref)),
  ...lastActive.map(p => b => b.update(p.ref, { lastActive: FieldValue.delete() })),
  ...markers.map(ref => b => b.delete(ref)),
  ...(state.exists ? [b => b.delete(state.ref)] : []),
]
for (let i = 0; i < steps.length; i += 400) {
  const b = db.batch()
  for (const step of steps.slice(i, i + 400)) step(b)
  await b.commit()
}
console.log(`done, ${steps.length} writes`)
process.exit(0)
