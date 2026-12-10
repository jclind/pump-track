// processOutbox tests, row 14 of the backend overhaul plan. The lease cases
// call deliverOutboxMail with a fake transport on docs in `outboxTest`, so the
// real trigger in the Functions emulator never races them. The last two cases
// go through the real trigger, whose emulator transport sends nothing.
// `npm run test:functions` builds functions/ and starts the emulators.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('no emulator hosts set; run this through npm run test:functions')
}
process.env.GCLOUD_PROJECT ||= 'demo-pump-track'

const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { getFirestore } = require('firebase-admin/firestore')
const fns = require('./lib/index.js')
const { deliverOutboxMail, getTransport, LEASE_MS } = require('./lib/outbox.js')
const db = getFirestore()

const sleep = ms => new Promise(r => setTimeout(r, ms))
const MAIL = {
  to: ['o-a@example.com'],
  message: { subject: 'New Friend Request', html: '<p>hi</p>', text: 'hi' },
}
// Records what it was asked to send. With an error, rejects instead.
const fakeTransport = error => {
  const sent = []
  return { sent, sendMail: async mail => { if (error) throw error; sent.push(mail) } }
}
const seed = async (id, delivery) => {
  const ref = db.doc(`outboxTest/${id}`)
  await ref.set(delivery ? { ...MAIL, delivery } : MAIL)
  return ref
}
const delivery = async ref => (await ref.get()).data().delivery
const captureLogs = async fn => {
  const lines = []
  const write = process.stderr.write
  process.stderr.write = chunk => { lines.push(String(chunk)); return true }
  try { await fn() } finally { process.stderr.write = write }
  return lines
}

test('a new outbox doc sends once and is marked SUCCESS', async () => {
  const ref = await seed('new')
  const t = fakeTransport()
  await deliverOutboxMail(ref, t, 'PumpTrack <from@example.com>')
  assert.deepEqual(t.sent, [{
    from: 'PumpTrack <from@example.com>', to: MAIL.to, ...MAIL.message,
  }])
  assert.equal((await delivery(ref)).state, 'SUCCESS')
})

test('retry inside the lease throws and sends nothing', async () => {
  const ref = await seed('held', { state: 'PROCESSING', leaseExpireTime: Date.now() + LEASE_MS })
  const t = fakeTransport()
  await assert.rejects(deliverOutboxMail(ref, t, 'x'), /lease held/)
  assert.equal(t.sent.length, 0)
  assert.equal((await delivery(ref)).state, 'PROCESSING')
})

test('retry after an expired lease sends once', async () => {
  const ref = await seed('expired', { state: 'PROCESSING', leaseExpireTime: Date.now() - 1 })
  const t = fakeTransport()
  await deliverOutboxMail(ref, t, 'x')
  await deliverOutboxMail(ref, t, 'x')
  assert.equal(t.sent.length, 1)
  assert.equal((await delivery(ref)).state, 'SUCCESS')
})

test('retry after SUCCESS sends nothing', async () => {
  const ref = await seed('done', { state: 'SUCCESS' })
  const t = fakeTransport()
  await deliverOutboxMail(ref, t, 'x')
  assert.equal(t.sent.length, 0)
})

test('two runs at once send once', async () => {
  const ref = await seed('parallel')
  const t = fakeTransport()
  const results = await Promise.allSettled([
    deliverOutboxMail(ref, t, 'x'), deliverOutboxMail(ref, t, 'x'),
  ])
  assert.equal(t.sent.length, 1)
  // The other run either lost the lease or started after SUCCESS.
  for (const r of results) {
    if (r.status === 'rejected') assert.match(r.reason.message, /lease held/)
  }
  assert.equal((await delivery(ref)).state, 'SUCCESS')
})

test('a connection error is thrown for a retry, which sends after the lease', async () => {
  const ref = await seed('flaky')
  const down = fakeTransport(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }))
  await assert.rejects(deliverOutboxMail(ref, down, 'x'), /timed out/)
  assert.equal((await delivery(ref)).state, 'PROCESSING')
  const t = fakeTransport()
  await deliverOutboxMail(ref, t, 'x', Date.now() + LEASE_MS + 1)
  assert.equal(t.sent.length, 1)
})

test('event older than 2 h logs the outbox id and sends nothing', async () => {
  const ref = await seed('stale')
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000 - 60000).toISOString()
  const lines = await captureLogs(() =>
    fns.processOutbox.run({ id: 'event-1', time: old, params: { id: 'stale' }, data: { ref } }))
  const logged = lines.filter(l => l.includes('outbox email not sent')).map(l => JSON.parse(l))
  assert.equal(logged.length, 1)
  assert.equal(logged[0].outboxId, 'stale')
  assert.equal(logged[0].severity, 'ERROR')
  assert.equal(await delivery(ref), undefined)
})

test('the emulator transport never opens a connection', async () => {
  const t = await getTransport()
  assert.equal(t.options.jsonTransport, true)
})

test('the real trigger takes a new outbox doc to SUCCESS', async () => {
  const ref = db.doc('outbox/o-real')
  await ref.create(MAIL)
  let d
  for (let i = 0; i < 120 && d?.state !== 'SUCCESS'; i++) {
    await sleep(250)
    d = await delivery(ref)
  }
  assert.equal(d?.state, 'SUCCESS')
})
