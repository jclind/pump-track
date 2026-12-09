// Helpers for run-test.sh. Emulator only.
//   snapshot   prints every friendships doc as JSON
//   old        prints every old subcollection doc as JSON
//   live       changes pairs the way users would after cutover
//   afterlive  checks that a reverse carried those changes to the old model
//   rebuilt    checks that --apply after that reverse rebuilt the live pair
import { init, OLD, pairId, isProd, die, FieldValue } from './lib.mjs'
if (isProd) die('check.mjs is emulator only')
const { db } = init({ writes: true })
const cmd = process.argv[2]
const has = async p => (await db.doc(p).get()).exists
const expect = (label, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) process.exitCode = 1 }
const ts = v => v?.toMillis?.() ?? v

if (cmd === 'snapshot') {
  const s = (await db.collection('friendships').orderBy('__name__').get()).docs
    .map(d => [d.id, { ...d.data(), createdAt: ts(d.data().createdAt), acceptedAt: ts(d.data().acceptedAt) }])
  console.log(JSON.stringify(s))
}
if (cmd === 'old') {
  const out = []
  for (const p of (await db.collection('userProfileData').orderBy('__name__').get()).docs) {
    for (const coll of Object.values(OLD)) {
      for (const d of (await p.ref.collection(coll).orderBy('__name__').get()).docs) out.push([d.ref.path, d.data()])
    }
  }
  console.log(JSON.stringify(out))
}
if (cmd === 'live') {
  await db.doc(`friendships/${pairId('u01', 'u02')}`).delete() // unfriended after cutover
  await db.doc(`friendships/${pairId('u06', 'u07')}`).set({ users: ['u06', 'u07'], requester: 'u06', recipient: 'u07', status: 'pending', createdAt: FieldValue.serverTimestamp() })
  console.log('deleted pair u01_u02, created live pending u06 -> u07')
}
if (cmd === 'afterlive') {
  expect('unfriend after cutover survives reverse (both friend docs gone)', !(await has(`userProfileData/u01/${OLD.friends}/u02`)) && !(await has(`userProfileData/u02/${OLD.friends}/u01`)))
  expect('live request after cutover survives reverse', await has(`userProfileData/u06/${OLD.outgoing}/u07`) && await has(`userProfileData/u07/${OLD.incoming}/u06`))
  const u01 = (await db.doc('userProfileData/u01').get()).data()
  expect(`u01 numFriends recounted to 1 (is ${u01.numFriends})`, u01.numFriends === 1)
  expect('one-sided friend doc left one-sided (pair untouched)', await has(`userProfileData/u03/${OLD.friends}/u04`) && !(await has(`userProfileData/u04/${OLD.friends}/u03`)))
  expect('stale pending beside a friendship left as it was', await has(`userProfileData/u03/${OLD.outgoing}/u01`))
  expect('no markers left', (await db.collection('friendshipMigrations').get()).empty)
  expect('migrationState says reverse', (await db.doc('migrationState/friendships').get()).data()?.lastRun === 'reverse')
}
if (cmd === 'rebuilt') {
  const p = (await db.doc(`friendships/${pairId('u06', 'u07')}`).get()).data()
  expect('live pair rebuilt from the old model: same users and status', p && p.users.join() === 'u06,u07' && p.status === 'pending' && p.requester === 'u06' && p.migrated === true)
  expect('pair removed during the rollback window stays gone', !(await has(`friendships/${pairId('u01', 'u02')}`)))
}
process.exit()
