// Two signed-in users run the friend flow the way the client does it
// (backend overhaul plan, PR row 11, src/services/friends.ts): the same
// writes, with a writeId, and the same listener query. Each user's listener
// has to see the other's change. Run with `npm run test:rules`.
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing'
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'
import { randomUUID } from 'node:crypto'
import { A, B, C, setupEnv, seed } from './helpers.mjs'

let env
before(async () => {
  env = await setupEnv('firestore.rules')
})
after(() => env.cleanup())
beforeEach(() => seed(env))

const pairOf = (a, b) => [a, b].sort().join('_')
const PAIR = pairOf(A, B)

// The client's listener for one user. `until(fn)` resolves with the first
// split state that passes fn, including the current one.
const listen = uid => {
  const f = env.authenticatedContext(uid).firestore()
  let latest = null
  const waiters = []
  const split = snap => {
    const pairs = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
    return {
      friends: pairs.filter(p => p.status === 'accepted').map(p => p.id),
      incoming: pairs.filter(p => p.status === 'pending' && p.recipient === uid).map(p => p.id),
      outgoing: pairs.filter(p => p.status === 'pending' && p.requester === uid).map(p => p.id),
    }
  }
  const stop = onSnapshot(
    query(collection(f, 'friendships'), where('users', 'array-contains', uid)),
    snap => {
      latest = split(snap)
      for (const w of [...waiters]) {
        if (w.fn(latest)) {
          waiters.splice(waiters.indexOf(w), 1)
          w.resolve(latest)
        }
      }
    },
    err => waiters.forEach(w => w.reject(err))
  )
  const until = (fn, label) =>
    new Promise((resolve, reject) => {
      if (latest && fn(latest)) return resolve(latest)
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 5000)
      waiters.push({
        fn,
        resolve: v => (clearTimeout(timer), resolve(v)),
        reject: e => (clearTimeout(timer), reject(e)),
      })
    })
  return { f, until, stop }
}

const send = (f, me, them) =>
  setDoc(doc(f, 'friendships', pairOf(me, them)), {
    users: pairOf(me, them).split('_'),
    requester: me,
    recipient: them,
    status: 'pending',
    createdAt: serverTimestamp(),
    writeId: randomUUID(),
  })
const accept = (f, me, them) =>
  updateDoc(doc(f, 'friendships', pairOf(me, them)), {
    status: 'accepted',
    acceptedAt: serverTimestamp(),
    writeId: randomUUID(),
  })
const remove = (f, me, them) => deleteDoc(doc(f, 'friendships', pairOf(me, them)))

test('two users: send, accept, remove, each seen live by the other', async () => {
  const a = listen(A)
  const b = listen(B)
  try {
    await a.until(s => s.friends.length + s.incoming.length + s.outgoing.length === 0, 'A empty')
    await b.until(s => s.incoming.length === 0, 'B empty')

    await assertSucceeds(send(a.f, A, B))
    await a.until(s => s.outgoing.includes(PAIR), 'A outgoing')
    await b.until(s => s.incoming.includes(PAIR), 'B incoming')

    await assertSucceeds(accept(b.f, B, A))
    await a.until(s => s.friends.includes(PAIR) && s.outgoing.length === 0, 'A friends')
    await b.until(s => s.friends.includes(PAIR) && s.incoming.length === 0, 'B friends')

    await assertSucceeds(remove(a.f, A, B))
    await a.until(s => s.friends.length === 0, 'A after remove')
    await b.until(s => s.friends.length === 0, 'B after remove')
  } finally {
    a.stop()
    b.stop()
  }
})

test('two users: decline and cancel both clear the pair for both', async () => {
  const a = listen(A)
  const b = listen(B)
  try {
    await assertSucceeds(send(a.f, A, B))
    await b.until(s => s.incoming.includes(PAIR), 'B incoming')
    await assertSucceeds(remove(b.f, B, A))
    await a.until(s => s.outgoing.length === 0, 'A after decline')

    await assertSucceeds(send(a.f, A, B))
    await b.until(s => s.incoming.includes(PAIR), 'B incoming again')
    await assertSucceeds(remove(a.f, A, B))
    await b.until(s => s.incoming.length === 0, 'B after cancel')
  } finally {
    a.stop()
    b.stop()
  }
})

// The client counts the second refusal as done only after a server read
// shows the pair is gone (deleteFriendship in src/services/friends.ts).
test('double-click remove: the second delete is refused and the pair is gone', async () => {
  const a = listen(A)
  try {
    await assertSucceeds(send(a.f, A, B))
    await assertSucceeds(accept(env.authenticatedContext(B).firestore(), B, A))
    await a.until(s => s.friends.includes(PAIR), 'A friends')
    await assertSucceeds(remove(a.f, A, B))
    const err = await assertFails(remove(a.f, A, B))
    assert.equal(err.code, 'permission-denied')
    const s = await a.until(s => s.friends.length === 0, 'A after remove')
    assert.ok(![...s.friends, ...s.incoming, ...s.outgoing].includes(PAIR))
    const snap = await assertSucceeds(getDocFromServer(doc(a.f, 'friendships', PAIR)))
    assert.equal(snap.exists(), false)
  } finally {
    a.stop()
  }
})

test('a member may get a missing pair, and nobody else may', async () => {
  const fa = env.authenticatedContext(A).firestore()
  const fc = env.authenticatedContext(C).firestore()
  const snap = await assertSucceeds(getDocFromServer(doc(fa, 'friendships', PAIR)))
  assert.equal(snap.exists(), false)
  await assertFails(getDocFromServer(doc(fc, 'friendships', PAIR)))
})

test('a request to someone who already has a pair with you is refused', async () => {
  const fa = env.authenticatedContext(A).firestore()
  const fb = env.authenticatedContext(B).firestore()
  await assertSucceeds(send(fa, A, B))
  // B's send is an update of the existing pair, which the rules refuse.
  const err = await assertFails(send(fb, B, A))
  assert.equal(err.code, 'permission-denied')
})

test("a user's listener never returns another pair's docs", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const f = ctx.firestore()
    await setDoc(doc(f, 'friendships', pairOf('carol', 'dave')), {
      users: pairOf('carol', 'dave').split('_'),
      requester: 'carol',
      recipient: 'dave',
      status: 'accepted',
      createdAt: 1,
    })
  })
  const a = listen(A)
  try {
    const s = await a.until(() => true, 'A first snapshot')
    assert.deepEqual(s, { friends: [], incoming: [], outgoing: [] })
  } finally {
    a.stop()
  }
})
