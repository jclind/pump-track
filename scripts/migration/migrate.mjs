// Friendship migration (backend overhaul plan, §5.2 and row 10).
//
//   node scripts/migration/migrate.mjs --dry-run | --apply [--stop-after N] [--pause-before-profiles]
//   node scripts/migration/migrate.mjs --verify [--counts <file> --allow-drop N]
//   node scripts/migration/migrate.mjs --reverse | --reverse-dry-run [--stop-after N]
//   node scripts/migration/migrate.mjs --recount-profiles [--uid U] [--totals-only]
//   node scripts/migration/migrate.mjs --recount-titles [--uid U]
//
// Emulator by default. --prod targets the real project (see lib.mjs).
// Reports name pairs and profiles by an 8-character hash, never by uid.
import { init, flag, option, die, isProd, Timestamp, pairId, hash, OLD, countOf } from './lib.mjs'

const MODES = ['--dry-run', '--apply', '--verify', '--reverse', '--reverse-dry-run', '--recount-profiles', '--recount-titles']
let picked = MODES.filter(m => flag(m))
// --reverse --reverse-dry-run is the same as --reverse-dry-run.
if (picked.includes('--reverse-dry-run')) picked = picked.filter(m => m !== '--reverse')
if (picked.length !== 1) die(`pass exactly one of ${MODES.join(', ')}`)
const mode = picked[0]
// Row 15 removes the old model. Without its docs and markers, --apply would
// see every migrated pair as a leftover and delete the friendship.
if (isProd && ['--dry-run', '--apply', '--reverse', '--reverse-dry-run'].includes(mode)) {
  die(`${mode} is over for --prod: the old friend model was removed (README.md, Rollback)`)
}
const stopAfter = option('--stop-after')
if (stopAfter !== undefined) {
  if (isProd) die('--stop-after is for tests and is refused with --prod')
  if (mode !== '--apply' && mode !== '--reverse') die('--stop-after only works with --apply or --reverse')
  if (!/^\d+$/.test(stopAfter)) die('--stop-after needs a whole number')
}
// --pause-before-profiles (tests only) waits for a line on stdin after the
// pair writes, so a test can write a profile between load and recount.
const pauseBeforeProfiles = flag('--pause-before-profiles')
if (pauseBeforeProfiles) {
  if (isProd) die('--pause-before-profiles is for tests and is refused with --prod')
  if (mode !== '--apply') die('--pause-before-profiles only works with --apply')
}
const onlyUid = option('--uid')
const writes = ['--apply', '--reverse', '--recount-profiles', '--recount-titles'].includes(mode)
const { db } = init({ writes })

const ms = v => (typeof v === 'number' ? v : v?.toMillis?.() ?? null)
const norm = o => o && Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, v instanceof Timestamp ? v.toMillis() : v]))
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))
const STATE = 'migrationState/friendships'

// ---------- load ----------
const load = async () => {
  const profiles = new Map()
  const old = [] // {uid, kind, other, date, data, ref}
  for (const p of (await db.collection('userProfileData').get()).docs) {
    profiles.set(p.id, p.data())
    for (const [kind, coll] of Object.entries(OLD)) {
      for (const d of (await p.ref.collection(coll).get()).docs) {
        old.push({ uid: p.id, kind, other: d.id, date: d.data().date, data: d.data(), ref: d.ref })
      }
    }
  }
  const nameToUid = new Map(), uidToNames = new Map()
  for (const u of (await db.collection('usernames').get()).docs) {
    nameToUid.set(u.id, u.data().uid)
    uidToNames.set(u.data().uid, [...(uidToNames.get(u.data().uid) || []), u.id])
  }
  const pairs = new Map()
  for (const f of (await db.collection('friendships').get()).docs) pairs.set(f.id, f.data())
  // A marker per pair holds {at, status, requester} as the migration set
  // them. The old docs of a marked pair are never read again.
  const markers = new Map()
  for (const m of (await db.collection('friendshipMigrations').get()).docs) markers.set(m.id, m.data())
  const lastRun = (await db.doc(STATE).get()).data()?.lastRun
  return { profiles, old, nameToUid, uidToNames, pairs, markers, lastRun }
}

const reportBag = () => {
  const bag = new Map()
  const report = (kind, id) => {
    if (!bag.has(kind)) bag.set(kind, new Set())
    bag.get(kind).add(hash(id))
  }
  const print = () => { for (const [k, s] of bag) console.log(`  ${k}: ${s.size} [${[...s].join(' ')}]`) }
  return { report, print }
}

// ---------- old model -> desired friendships ----------
const buildDesired = ({ profiles, old }, report) => {
  const ev = new Map()
  for (const r of old) {
    if (r.uid === r.other) { report('self pair skipped', r.uid); continue }
    if (!profiles.has(r.other)) { report('pair with missing profile skipped', pairId(r.uid, r.other)); continue }
    const id = pairId(r.uid, r.other)
    const e = ev.get(id) || { friends: [], pending: [] }
    if (r.kind === 'friends') e.friends.push({ side: r.uid, date: r.date })
    else if (r.kind === 'outgoing') e.pending.push({ requester: r.uid, recipient: r.other, date: r.date, side: 'out' })
    else e.pending.push({ requester: r.other, recipient: r.uid, date: r.date, side: 'in' })
    ev.set(id, e)
  }
  const desired = new Map()
  for (const [id, e] of ev) {
    const users = id.split('_')
    const dates = [...e.friends, ...e.pending].map(x => x.date).filter(Number.isFinite)
    const createdAt = Timestamp.fromMillis(dates.length ? Math.min(...dates) : 0)
    if (e.friends.length) {
      if (new Set(e.friends.map(f => f.side)).size === 1) report('one-sided friend doc counted as accepted', id)
      if (e.pending.length) report('accepted beats pending', id)
      const firstReq = [...e.pending].sort((a, b) => a.date - b.date)[0]
      const requester = firstReq?.requester ?? users[0]
      const fd = e.friends.map(f => f.date).filter(Number.isFinite)
      desired.set(id, {
        users, requester, recipient: users.find(u => u !== requester), status: 'accepted', createdAt,
        acceptedAt: fd.length ? Timestamp.fromMillis(Math.min(...fd)) : createdAt, migrated: true,
      })
    } else {
      if (new Set(e.pending.map(p => p.requester)).size > 1) report('opposite pending requests, kept the earlier', id)
      const keep = [...e.pending].sort((a, b) => a.date - b.date)[0]
      const sides = new Set(e.pending.filter(p => p.requester === keep.requester).map(p => p.side))
      if (sides.size === 1) report('one-sided pending request', id)
      desired.set(id, {
        users, requester: keep.requester, recipient: keep.recipient, status: 'pending',
        createdAt: Number.isFinite(keep.date) ? Timestamp.fromMillis(keep.date) : createdAt, migrated: true,
      })
    }
  }
  return desired
}

// Commits units of writes. A unit (one pair's marker and pair doc) always
// lands in one batch. Batches hold at most 400 writes.
const commitUnits = async (units, limit = Infinity) => {
  let done = 0
  let b = db.batch(), n = 0
  const flush = async () => { if (n) await b.commit(); b = db.batch(); n = 0 }
  for (const u of units) {
    if (done >= limit) break
    if (n + u.length > 400) await flush()
    for (const w of u) {
      if (w.op === 'delete') b.delete(w.ref)
      else if (w.op === 'update') b.update(w.ref, w.data)
      else b.set(w.ref, w.data)
      n++
    }
    done++
    if (limit !== Infinity) await flush() // --stop-after: one pair per batch
  }
  await flush()
  return done
}

const acceptedCounts = pairs => {
  const m = new Map()
  for (const p of pairs.values()) if (p.status === 'accepted') for (const u of p.users) m.set(u, (m.get(u) || 0) + 1)
  return m
}

// The username the profile should hold, or undefined when it's right or
// needs a manual fix. A uid may own several names, since a rename keeps the
// old one. Only the one on the profile has to be its own.
const usernameFix = (state, uid, p, report) => {
  if (p.username && state.nameToUid.get(p.username) === uid) return undefined
  const owned = state.uidToNames.get(uid) || []
  if (owned.length !== 1) { report('profile username needs a manual fix', uid); return undefined }
  report(p.username ? 'profile username not owned, set to owned name' : 'username backfilled', uid)
  return owned[0]
}

// ---------- profile and title recounts ----------
const friendsQuery = uid => db.collection('friendships').where('users', 'array-contains', uid).where('status', '==', 'accepted')

// Recounts one profile in a transaction, because the triggers may write the
// same fields. `extra` holds a username fix. With `backfillLastActive`, a
// profile without lastActiveAt gets one from lastActive or createdAt. That's
// decided on the profile read in the transaction, so a lastActiveAt the app
// wrote after load is kept. Returns the changed field names.
const recountProfile = async (uid, { friends = true, extra = {}, backfillLastActive = false, dry = false, expectFriends }) => {
  const ref = db.doc(`userProfileData/${uid}`)
  const wq = db.collection(`usersData/${uid}/workouts`).count()
  const eq = db.collection(`usersData/${uid}/exercises`).count()
  const run = async tx => {
    const get = q => (tx ? tx.get(q) : q.get())
    const [snap, w, e, f] = await Promise.all([get(ref), get(wq), get(eq), friends && expectFriends === undefined ? get(friendsQuery(uid).count()) : null])
    if (!snap.exists) return []
    const p = snap.data()
    const upd = { ...extra }
    if (backfillLastActive && !p.lastActiveAt) upd.lastActiveAt = Timestamp.fromMillis(p.lastActive ?? p.createdAt ?? Date.now())
    if (p.totalWorkouts !== w.data().count) upd.totalWorkouts = w.data().count
    if (p.totalExercises !== e.data().count) upd.totalExercises = e.data().count
    if (friends) {
      const n = expectFriends ?? f.data().count
      if (p.numFriends !== n) upd.numFriends = n
    }
    if (Object.keys(upd).length && tx) tx.update(ref, upd)
    return Object.keys(upd)
  }
  return dry ? run(null) : db.runTransaction(run)
}

const positive = m => Object.fromEntries(Object.entries(m || {}).filter(([, v]) => typeof v === 'number' && v > 0).sort())
// Keys are normalized the way 1.9.x normalizes titles (tracker.ts
// normalizeTitle), so a name saved by an older app as "Push Day " counts
// under "push day".
const tally = (docs, field) => {
  const m = {}
  for (const d of docs) {
    const raw = d.data()[field]
    const name = typeof raw === 'string' ? raw.toLowerCase().trim() : ''
    if (name) m[name] = (m[name] || 0) + 1
  }
  return m
}

// Counts workout and exercise names and sets both title maps whole, in one
// transaction, because 1.9.x tabs may run their titles transaction at the
// same time. Keys at 0 or below in the stored map are ignored when comparing.
const recountTitles = async (uid, { dry = false } = {}) => {
  const ref = db.doc(`usersData/${uid}`)
  const run = async tx => {
    const get = q => (tx ? tx.get(q) : q.get())
    const [snap, ws, es] = await Promise.all([get(ref), get(ref.collection('workouts')), get(ref.collection('exercises'))])
    const workoutTitles = tally(ws.docs, 'name')
    const exerciseTitles = tally(es.docs, 'name')
    const cur = snap.data() || {}
    const ok = same(positive(cur.workoutTitles), positive(workoutTitles)) && same(positive(cur.exerciseTitles), positive(exerciseTitles))
    if (!ok && tx) tx.set(ref, { workoutTitles, exerciseTitles }, { mergeFields: ['workoutTitles', 'exerciseTitles'] })
    return !ok
  }
  return dry ? run(null) : db.runTransaction(run)
}

const uidsFor = profiles => {
  if (!onlyUid) return [...profiles.keys()]
  if (!profiles.has(onlyUid)) die('no profile with that uid')
  return [onlyUid]
}

// ---------- --dry-run, --apply ----------
if (mode === '--dry-run' || mode === '--apply') {
  const apply = mode === '--apply'
  const state = await load()
  const { report, print } = reportBag()
  const desired = buildDesired(state, report)
  // After a reverse, the old model is the truth and every pair doc is a
  // leftover, so the run rebuilds every pair from the old model.
  const rebuild = state.lastRun === 'reverse'
  const units = []
  // Deletes that must commit before `units` start (see the rebuild below).
  const firstUnits = []
  const finalPairs = new Map(state.pairs)
  let replaced = 0, deleted = 0
  const marker = p => ({ op: 'set', ref: db.doc(`friendshipMigrations/${p.id}`), data: { at: Timestamp.now(), status: p.status, requester: p.requester } })
  for (const [id, d] of desired) {
    if (state.markers.has(id)) { if (!state.pairs.has(id)) report('removed after migration, old docs ignored', id); continue }
    const cur = state.pairs.get(id)
    if (!rebuild) {
      if (cur && !cur.migrated) {
        // The marker records the old model's state. The live doc differs
        // from it, so a reverse rewrites this pair's old docs from the doc.
        report('live pair doc kept over old model', id)
        units.push([marker({ id, ...d })])
        continue
      }
      // The old model can't hold requester or createdAt for an accepted
      // pair, so a migrated doc whose state still matches is kept.
      if (cur?.migrated && cur.status === d.status && (d.status === 'accepted' || cur.requester === d.requester)) {
        units.push([marker({ id, ...cur })])
        continue
      }
    }
    const u = [marker({ id, ...d })]
    if (!same(cur, d)) {
      // A leftover doc whose status changes is deleted in an earlier batch
      // and created again here. An update from pending to accepted would make
      // onFriendshipWritten send a late "accepted" email, maybe to the wrong
      // user, since the old model can't say who sent the request. A create
      // sends no email.
      if (rebuild && cur && cur.status !== d.status) firstUnits.push([{ op: 'delete', ref: db.doc(`friendships/${id}`) }])
      u.push({ op: 'set', ref: db.doc(`friendships/${id}`), data: d })
      finalPairs.set(id, d)
      if (cur) replaced++
    }
    units.push(u)
  }
  for (const [id, cur] of state.pairs) {
    if (desired.has(id) || state.markers.has(id)) continue
    if (rebuild || cur.migrated) {
      units.push([{ op: 'delete', ref: db.doc(`friendships/${id}`) }])
      finalPairs.delete(id)
      deleted++
    }
  }
  const pairWrites = [...firstUnits, ...units].reduce((n, u) => n + u.length, 0)
  console.log(`${mode}: ${state.profiles.size} profiles, ${state.old.length} old relation docs, ${desired.size} pairs`)
  if (rebuild) console.log(`rebuild after reverse: ${replaced} pair docs replaced, ${deleted} deleted`)

  if (apply) {
    const limit = stopAfter === undefined ? Infinity : Number(stopAfter)
    let done = await commitUnits(firstUnits, limit)
    if (done === firstUnits.length) done += await commitUnits(units, limit - done)
    if (done < firstUnits.length + units.length) {
      console.log(`stopped after ${done} of ${firstUnits.length + units.length} pair batches (--stop-after)`)
      print()
      process.exit(0)
    }
  }

  if (apply && pauseBeforeProfiles) {
    console.log('paused before profiles')
    const { createInterface } = await import('node:readline')
    await new Promise(resolve => createInterface({ input: process.stdin }).once('line', resolve))
  }

  // Profiles: username, lastActiveAt, numFriends, totals. In a dry run
  // numFriends comes from the pairs the run would leave.
  const counts = acceptedCounts(finalPairs)
  let profileWrites = 0
  for (const [uid, p] of state.profiles) {
    const extra = {}
    const name = usernameFix(state, uid, p, report)
    if (name) extra.username = name
    const changed = await recountProfile(uid, { extra, backfillLastActive: true, dry: !apply, expectFriends: apply ? undefined : counts.get(uid) || 0 })
    if (changed.length) { profileWrites++; console.log(`  profile ${hash(uid)}: ${changed.join(',')}`) }
  }
  let titleWrites = 0
  for (const uid of state.profiles.keys()) {
    if (await recountTitles(uid, { dry: !apply })) { titleWrites++; console.log(`  titles ${hash(uid)}`) }
  }
  const stateWrite = state.lastRun !== 'apply'
  if (apply && stateWrite) await db.doc(STATE).set({ lastRun: 'apply', at: Timestamp.now() })
  const total = pairWrites + profileWrites + titleWrites + (stateWrite ? 1 : 0)
  console.log(`${total} writes (${pairWrites} pair and marker, ${profileWrites} profile, ${titleWrites} titles, ${stateWrite ? 1 : 0} migrationState)`)
  print()
  process.exit(0)
}

// ---------- --verify ----------
if (mode === '--verify') {
  const state = await load()
  const fail = []
  for (const r of state.old) {
    if (r.uid === r.other || !state.profiles.has(r.other)) continue
    const id = pairId(r.uid, r.other)
    // A marked pair's old docs are frozen history. Whatever the pair doc now
    // holds (removed, requested again) is the truth.
    if (state.markers.has(id)) continue
    const p = state.pairs.get(id)
    if (!p) { fail.push(`old ${r.kind} has no pair doc: ${hash(id)}`); continue }
    if (r.kind === 'friends' && p.status !== 'accepted') fail.push(`friend doc but pair not accepted: ${hash(id)}`)
  }
  for (const [id, p] of state.pairs) for (const u of p.users) if (!state.profiles.has(u)) fail.push(`pair ${hash(id)} missing a profile`)
  const accepted = acceptedCounts(state.pairs)
  for (const [uid, p] of state.profiles) {
    const h = hash(uid)
    // A profile made by a sign-up has no numFriends until its first friend,
    // and the client reads that as 0.
    if ((p.numFriends ?? 0) !== (accepted.get(uid) || 0)) fail.push(`numFriends ${h}: ${p.numFriends} vs ${accepted.get(uid) || 0}`)
    const tw = await countOf(db.collection(`usersData/${uid}/workouts`))
    const te = await countOf(db.collection(`usersData/${uid}/exercises`))
    if (p.totalWorkouts !== tw || p.totalExercises !== te) fail.push(`totals ${h}`)
    if (!p.username || state.nameToUid.get(p.username) !== uid) fail.push(`username ${h}`)
    if (!p.lastActiveAt) fail.push(`lastActiveAt ${h}`)
    if (await recountTitles(uid, { dry: true })) fail.push(`titles ${h}`)
  }
  const countsFile = option('--counts')
  if (countsFile) {
    // Judgment (plan §5.4): workout saves stay allowed during the cutover,
    // so allow up to N deleted workouts per user since the backup.
    const n = Number(option('--allow-drop') ?? 0)
    if (!Number.isInteger(n) || n < 0) die('--allow-drop needs a whole number')
    const { readFileSync } = await import('node:fs')
    const want = JSON.parse(readFileSync(countsFile, 'utf8'))
    for (const [uid, b] of Object.entries(want)) {
      const w = await countOf(db.collection(`usersData/${uid}/workouts`))
      const e = await countOf(db.collection(`usersData/${uid}/exercises`))
      if (w < b.workouts - n) fail.push(`workouts ${hash(uid)}: ${w} vs backup ${b.workouts}, allowed drop ${n}`)
      if (e < b.exercises - n * b.maxExercisesPerWorkout) fail.push(`exercises ${hash(uid)}: ${e} vs backup ${b.exercises}, allowed drop ${n * b.maxExercisesPerWorkout}`)
    }
  }
  console.log(fail.length ? `verify FAILED (${fail.length})\n  ${fail.join('\n  ')}` : 'verify OK')
  process.exit(fail.length ? 1 : 0)
}

// ---------- --reverse, --reverse-dry-run ----------
if (mode === '--reverse' || mode === '--reverse-dry-run') {
  const dry = mode === '--reverse-dry-run'
  const state = await load()
  const { report, print } = reportBag()
  const valid = (a, b) => a !== b && state.profiles.has(a) && state.profiles.has(b)
  const oldByPair = new Map()
  for (const r of state.old) {
    if (!valid(r.uid, r.other)) continue
    const id = pairId(r.uid, r.other)
    oldByPair.set(id, [...(oldByPair.get(id) || []), r])
  }
  // After a reverse, pair docs are leftovers and the old model is the
  // truth, so only markers (none, unless a run stopped early) count.
  const ids = new Set(state.markers.keys())
  if (state.lastRun !== 'reverse') for (const id of state.pairs.keys()) ids.add(id)
  else if (state.pairs.size) console.log(`last run was a reverse: ${state.pairs.size} pair docs are leftovers and ignored`)

  const writes = [] // old doc writes
  const kinds = {}
  const add = (kind, w) => { writes.push(w); kinds[kind] = (kinds[kind] || 0) + 1 }
  const touched = new Set()
  const friendDocs = new Map() // uid -> Set(other) after the reverse
  for (const r of state.old) if (r.kind === 'friends') friendDocs.set(r.uid, new Set([...(friendDocs.get(r.uid) || []), r.other]))
  const setFriend = (uid, other, on) => {
    const s = friendDocs.get(uid) || new Set()
    if (on) s.add(other); else s.delete(other)
    friendDocs.set(uid, s)
  }

  for (const id of ids) {
    const m = state.markers.get(id)
    const p = state.pairs.get(id)
    const [a, b] = id.split('_')
    if (!valid(a, b)) { report('pair with a missing profile left alone', id); continue }
    if (m && p && p.status === m.status && p.requester === m.requester) continue // as migrated
    const want = new Map() // path -> data
    if (p) {
      const name = u => state.profiles.get(u)?.username ?? ''
      const put = (uid, kind, other, date) => want.set(`userProfileData/${uid}/${OLD[kind]}/${other}`, { friendUID: other, friendUsername: name(other), date })
      if (p.status === 'accepted') {
        const d = ms(p.acceptedAt) ?? ms(p.createdAt)
        put(a, 'friends', b, d); put(b, 'friends', a, d)
      } else {
        const d = ms(p.createdAt)
        put(p.requester, 'outgoing', p.recipient, d); put(p.recipient, 'incoming', p.requester, d)
      }
    }
    let changed = false
    for (const r of oldByPair.get(id) || []) {
      const path = r.ref.path
      if (!want.has(path)) {
        add(`delete old ${r.kind}`, { op: 'delete', ref: r.ref })
        if (r.kind === 'friends') setFriend(r.uid, r.other, false)
        changed = true
      } else if (same(r.data, want.get(path))) want.delete(path)
    }
    for (const [path, data] of want) {
      const [, uid, coll, other] = path.split('/')
      const kind = Object.keys(OLD).find(k => OLD[k] === coll)
      add(`set old ${kind}`, { op: 'set', ref: db.doc(path), data })
      if (kind === 'friends') setFriend(uid, other, true)
      changed = true
    }
    // Both users get a numFriends recount even when the old docs already
    // match, because a rerun after a reverse stopped before its numFriends
    // writes finds nothing to change.
    touched.add(a); touched.add(b)
    if (changed) { report(p ? (m ? 'pair changed after migration' : 'pair created after migration') : 'pair removed after migration', id) }
  }
  // numFriends for the users of pairs not left as migrated, from the friends
  // docs left. Only counts that differ are written.
  const profileWrites = []
  for (const uid of touched) {
    const n = (friendDocs.get(uid) || new Set()).size
    if (state.profiles.get(uid).numFriends !== n) profileWrites.push({ op: 'update', ref: db.doc(`userProfileData/${uid}`), data: { numFriends: n } })
  }
  if (profileWrites.length) kinds['numFriends'] = profileWrites.length
  // migrationState goes after the old docs and numFriends and before the
  // markers. A reverse that stops before it reruns from every pair doc. One
  // that stops after it reruns from the markers left, so an as-migrated pair
  // whose marker is already gone isn't read as a pair created after cutover.
  const markerWrites = [...state.markers.keys()].map(id => ({ op: 'delete', ref: db.doc(`friendshipMigrations/${id}`) }))
  if (markerWrites.length) kinds['delete marker'] = markerWrites.length
  const total = writes.length + profileWrites.length + markerWrites.length
  console.log(`${mode}: ${total} writes besides migrationState`, kinds)
  print()
  if (!dry) {
    const stateWrite = { op: 'set', ref: db.doc(STATE), data: { lastRun: 'reverse', at: Timestamp.now() } }
    const units = [...writes, ...profileWrites, stateWrite, ...markerWrites].map(w => [w])
    const done = await commitUnits(units, stopAfter === undefined ? Infinity : Number(stopAfter))
    if (done < units.length) console.log(`stopped after ${done} of ${units.length} writes (--stop-after)`)
  }
  process.exit(0)
}

// ---------- --recount-profiles ----------
if (mode === '--recount-profiles') {
  const state = await load()
  const totalsOnly = flag('--totals-only')
  // After a reverse, pair docs are leftovers and would give wrong friend counts.
  if (state.lastRun === 'reverse' && !totalsOnly) die('the last run was a --reverse, so pair docs are stale. Pass --totals-only.')
  let n = 0
  for (const uid of uidsFor(state.profiles)) {
    const changed = await recountProfile(uid, { friends: !totalsOnly })
    if (changed.length) { n++; console.log(`  profile ${hash(uid)}: ${changed.join(',')}`) }
  }
  console.log(`--recount-profiles${totalsOnly ? ' --totals-only' : ''}: ${n} profiles changed`)
  process.exit(0)
}

// ---------- --recount-titles ----------
if (mode === '--recount-titles') {
  const state = await load()
  let n = 0
  for (const uid of uidsFor(state.profiles)) if (await recountTitles(uid)) { n++; console.log(`  titles ${hash(uid)}`) }
  console.log(`--recount-titles: ${n} users changed`)
  process.exit(0)
}
