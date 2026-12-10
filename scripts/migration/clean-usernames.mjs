// One-time rename of the usernames sign-up used to make, a name plus seven
// digits. samlee8070000 becomes samlee, or samlee2 if that's taken. The old
// name stays theirs, so links to it keep working.
//
//   node scripts/migration/clean-usernames.mjs [--names]           dry run
//   node scripts/migration/clean-usernames.mjs --apply [--names]
//
// Emulator by default. --prod targets the real project (see lib.mjs), and
// with --apply it needs --backup. Safe to run again. Reports accounts by an
// 8-character hash. --names prints the usernames too.
import { init, flag, die, isProd, hash } from './lib.mjs'
import { RESERVED_USERNAMES, signupBase } from '../../src/util/username.ts'

const apply = flag('--apply')
const showNames = flag('--names')
const { db } = init({ writes: apply })

const LEGACY = /^(.*)\d{7}$/
// Someone who picked their own name keeps it, whatever it ends with.
const isLegacy = p => !p.usernameChanges && typeof p.username === 'string' && LEGACY.test(p.username)

// samlee, samlee2, samlee3 and on.
function* candidates(username) {
  const base = signupBase(username.match(LEGACY)[1])
  for (let n = 1; n <= 200; n++) {
    const name = n === 1 ? base : `${base}${n}`
    if (!RESERVED_USERNAMES.includes(name)) yield name
  }
}

const accounts = (await db.collection('userProfileData').get()).docs
  .map(d => ({ uid: d.id, ...d.data() }))
  .filter(isLegacy)
  // The plain name goes to whoever has used the app most.
  .sort((a, b) => (b.totalWorkouts ?? 0) - (a.totalWorkouts ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0))

// Names this dry run would already have given out.
const given = new Set()
// The profile and each name are read inside the transaction, so a rename or a
// sign-up while this runs is never overwritten.
const rename = ({ uid, username: expected }) => db.runTransaction(async tx => {
  const ref = db.doc(`userProfileData/${uid}`)
  const p = (await tx.get(ref)).data()
  if (!p || p.username !== expected || !isLegacy(p)) return null
  const old = (await tx.get(db.doc(`usernames/${expected}`))).data()
  if (old?.uid !== uid) return null
  for (const name of candidates(expected)) {
    if (given.has(name)) continue
    const nameRef = db.doc(`usernames/${name}`)
    const snap = await tx.get(nameRef)
    if (snap.exists && snap.data().uid !== uid) continue
    if (apply) {
      if (!snap.exists) tx.create(nameRef, { uid })
      tx.update(ref, { username: name })
    }
    return name
  }
  return null
})

let renamed = 0, numbered = 0
const skipped = []
for (const account of accounts) {
  const name = await rename(account)
  if (!name) { skipped.push(hash(account.uid)); continue }
  given.add(name)
  renamed++
  if (name !== signupBase(account.username.match(LEGACY)[1])) numbered++
  console.log(`  ${hash(account.uid)}${showNames ? ` ${account.username} -> ${name}` : ''}`)
}
console.log(`${isProd ? 'prod' : 'emulator'}: ${renamed} ${apply ? 'renamed' : 'to rename'}, ${numbered} of them with a number`)
if (skipped.length) die(`skipped ${skipped.length} [${skipped.join(' ')}]`, 1)
