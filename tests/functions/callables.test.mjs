// The 1.9.x callables in their cutover form, called over HTTP on the
// Functions emulator the way a 1.9.x tab calls them. Row 9 of the backend
// overhaul plan. `npm run test:functions` builds functions/ and starts the
// emulators.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST } = process.env
if (!FIRESTORE_EMULATOR_HOST || !FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('no emulator hosts set; run this through npm run test:functions')
}
const FUNCTIONS_HOST = process.env.FUNCTIONS_EMULATOR_HOST || '127.0.0.1:5001'
const PROJECT = 'demo-pump-track'
const DOCS = `projects/${PROJECT}/databases/(default)/documents`

// firebase-admin is a dependency of functions/, not of the app.
const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp, getApps } = require('firebase-admin/app')
const { getAuth } = require('firebase-admin/auth')
const { getFirestore } = require('firebase-admin/firestore')

if (!getApps().length) initializeApp({ projectId: PROJECT })
const db = getFirestore()

const PASSWORD = 'emulator-only'
const REFRESH = 'PumpTrack was updated. Refresh the page.'
// Every uid starts with c- so these docs don't touch the other files' users.
const A = 'c-alex'
const B = 'c-blair'
const pair = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)

const tokens = new Map()
const createUser = async uid => {
  await getAuth().createUser({ uid, email: `${uid}@example.com`, password: PASSWORD })
}
// Signs in through the Auth emulator's REST API and returns an ID token.
const idToken = async uid => {
  if (tokens.has(uid)) return tokens.get(uid)
  const res = await fetch(
    `http://${FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${uid}@example.com`, password: PASSWORD, returnSecureToken: true }),
    }
  )
  const body = await res.json()
  assert.ok(body.idToken, `sign-in failed for ${uid}`)
  tokens.set(uid, body.idToken)
  return body.idToken
}

// Calls an onCall function the way the client SDK does.
const call = async (name, data, uid) => {
  const headers = { 'Content-Type': 'application/json' }
  if (uid) headers.Authorization = `Bearer ${await idToken(uid)}`
  const res = await fetch(`http://${FUNCTIONS_HOST}/${PROJECT}/us-central1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ data }),
  })
  return { status: res.status, body: await res.json() }
}

// Writes the 1.9.x profile as the signed-in user, through the Firestore
// emulator's REST API, so firestore.rules decides. Same write as setDoc.
const writeProfileAsClient = async (uid, username) => {
  const createdAt = String(Date.now())
  const res = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}:commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await idToken(uid)}` },
    body: JSON.stringify({
      writes: [{
        update: {
          name: `${DOCS}/userProfileData/${uid}`,
          fields: {
            createdAt: { integerValue: createdAt },
            displayName: { stringValue: uid },
            photoUrl: { stringValue: '' },
            username: { stringValue: username },
            totalWorkouts: { integerValue: '0' },
            totalExercises: { integerValue: '0' },
            lastActive: { integerValue: createdAt },
          },
        },
      }],
    }),
  })
  return res.status
}

// The 1.9.x findUsernameForUid: a signed-in query on usernames by uid.
const findUsernameAsClient = async uid => {
  const res = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/${DOCS}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await idToken(uid)}` },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'usernames' }],
        where: { fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: uid } } },
        limit: 1,
      },
    }),
  })
  const rows = await res.json()
  const doc = rows.find(r => r.document)?.document
  return doc ? doc.name.split('/').pop() : null
}

const profile = async uid => (await db.doc(`userProfileData/${uid}`).get()).data()
const ownedNames = async uid =>
  (await db.collection('usernames').where('uid', '==', uid).get()).docs.map(d => d.id).sort()

// Every doc a friend callable could touch for the A and B pair.
const pairState = async () => {
  const paths = [
    `userProfileData/${A}`, `userProfileData/${B}`,
    `friendships/${pair(A, B)}`,
    `friendRequestEmailLog/${A}_${B}`, `friendRequestEmailLog/${B}_${A}`,
    'usernames/c-alex-name', 'usernames/c-blair-name',
  ]
  const docs = await Promise.all(paths.map(p => db.doc(p).get()))
  const subs = []
  for (const uid of [A, B]) {
    for (const sub of ['friends', 'incomingFriendRequests', 'outgoingFriendRequests']) {
      const snap = await db.collection(`userProfileData/${uid}/${sub}`).get()
      subs.push(snap.docs.map(d => [d.ref.path, d.data()]))
    }
  }
  const mail = (await db.collection('mail').get()).docs
    .filter(d => JSON.stringify(d.data().to ?? []).includes('c-'))
  return JSON.stringify([docs.map(d => d.data() ?? null), subs, mail.length])
}

const FRIEND_CALLS = [
  ['addFriend', { currUID: A, friendUID: B, currUsername: 'c-alex-name', friendUsername: 'c-blair-name' }],
  ['acceptFriendRequest', { currUID: A, friendUID: B, currUsername: 'c-alex-name', friendUsername: 'c-blair-name' }],
  ['removeFriend', { currUID: A, friendUID: B }],
  ['removeIncomingRequest', { currUID: A, friendUID: B }],
  ['removeOutgoingRequest', { currUID: A, friendUID: B }],
  ['getSuggestedFriends', { uid: A }],
  ['getUsersFriendData', { usersFriendList: [{ friendUID: B, friendUsername: 'c-blair-name', date: 1 }] }],
]

before(async () => {
  for (const uid of [A, B, 'c-carol', 'c-dana', 'c-erin', 'c-fern', 'c-gale', 'c-hal', 'c-ivy']) {
    await createUser(uid)
  }
  for (const uid of [A, B]) {
    await db.doc(`usernames/${uid}-name`).set({ uid })
    await db.doc(`userProfileData/${uid}`).set({
      createdAt: 1, displayName: uid, photoUrl: '', username: `${uid}-name`,
      totalWorkouts: 0, totalExercises: 0, lastActive: 1,
    })
  }
  // Old-model docs from before the migration, plus an incoming request, so
  // each friend callable has something it used to change.
  await db.doc(`userProfileData/${A}/incomingFriendRequests/${B}`).set({ friendUID: B, friendUsername: 'c-blair-name', date: 1 })
  await db.doc(`userProfileData/${B}/outgoingFriendRequests/${A}`).set({ friendUID: A, friendUsername: 'c-alex-name', date: 1 })
  // Pending and migrated, so the trigger sends no email.
  await db.doc(`friendships/${pair(A, B)}`).set({
    users: [A, B].sort(), requester: B, recipient: A, status: 'pending', createdAt: new Date(), migrated: true,
  })
})

for (const [name, data] of FRIEND_CALLS) {
  test(`each friend callable throws failed-precondition with the exact message and writes nothing: ${name}`, async () => {
    const before = await pairState()
    const res = await call(name, data, A)
    assert.equal(res.body.error?.status, 'FAILED_PRECONDITION', JSON.stringify(res.body))
    assert.equal(res.body.error?.message, REFRESH)
    assert.equal(await pairState(), before)
  })
}

test('getFriendshipStatus returns friends, incoming, outgoing, not_friends from friendships and writes nothing', async () => {
  const C = 'c-carol'
  const D = 'c-dana'
  const ref = db.doc(`friendships/${pair(C, D)}`)
  const status = async (curr, friend) => {
    const res = await call('getFriendshipStatus', { currUID: curr, friendUID: friend }, curr)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.result
  }

  assert.equal(await status(C, D), 'not_friends')
  assert.equal((await ref.get()).exists, false)

  // Old-model docs alone don't count.
  await db.doc(`userProfileData/${C}/friends/${D}`).set({ friendUID: D, date: 1 })
  assert.equal(await status(C, D), 'not_friends')

  await ref.set({ users: [C, D].sort(), requester: C, recipient: D, status: 'pending', createdAt: new Date(), migrated: true })
  const pending = JSON.stringify((await ref.get()).data())
  assert.equal(await status(C, D), 'outgoing')
  assert.equal(await status(D, C), 'incoming')
  assert.equal(JSON.stringify((await ref.get()).data()), pending)

  await ref.update({ status: 'accepted', acceptedAt: new Date() })
  const accepted = JSON.stringify((await ref.get()).data())
  assert.equal(await status(C, D), 'friends')
  assert.equal(await status(D, C), 'friends')
  assert.equal(JSON.stringify((await ref.get()).data()), accepted)
})

test('getFriendshipStatus refuses a caller who is not currUID', async () => {
  const res = await call('getFriendshipStatus', { currUID: A, friendUID: B }, B)
  assert.equal(res.body.error?.status, 'PERMISSION_DENIED')
})

test('setUsername refused when the caller has a profile', async () => {
  const res = await call('setUsername', { username: 'c-alex-new' }, A)
  assert.equal(res.body.error?.status, 'FAILED_PRECONDITION', JSON.stringify(res.body))
  assert.equal((await db.doc('usernames/c-alex-new').get()).exists, false)
  assert.deepEqual(await ownedNames(A), ['c-alex-name'])
})

test('setUsername refused when the caller owns another name', async () => {
  const E = 'c-erin'
  await db.doc('usernames/c-erin-first').set({ uid: E })
  const res = await call('setUsername', { username: 'c-erin-second' }, E)
  assert.equal(res.body.error?.status, 'FAILED_PRECONDITION', JSON.stringify(res.body))
  assert.deepEqual(await ownedNames(E), ['c-erin-first'])
})

test("setUsername ok on a retry of the caller's own name", async () => {
  const F = 'c-fern'
  await db.doc('usernames/c-fern-name').set({ uid: F })
  const res = await call('setUsername', { username: 'c-fern-name' }, F)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(await ownedNames(F), ['c-fern-name'])
})

test('setUsername ok for a new user', async () => {
  const G = 'c-gale'
  const res = await call('setUsername', { username: 'c-gale-name' }, G)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual(await ownedNames(G), ['c-gale-name'])
})

test('setUsername refuses a name someone else holds with already-exists', async () => {
  const res = await call('setUsername', { username: 'c-blair-name' }, 'c-ivy')
  assert.equal(res.body.error?.status, 'ALREADY_EXISTS', JSON.stringify(res.body))
  assert.deepEqual(await ownedNames(B), ['c-blair-name'])
  assert.deepEqual(await ownedNames('c-ivy'), [])
})

test('1.9.x sign-up path (setUsername then profile write) ends with a profile', async () => {
  const H = 'c-hal'
  // claimUsername's first try collides, so it tries another suffix, like
  // the 1.9.x loop does on already-exists.
  const taken = await call('setUsername', { username: 'c-alex-name' }, H)
  assert.equal(taken.body.error?.status, 'ALREADY_EXISTS')
  const ok = await call('setUsername', { username: 'c-hal-name' }, H)
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal(await writeProfileAsClient(H, 'c-hal-name'), 200)
  assert.equal((await profile(H))?.username, 'c-hal-name')
  // A later sign-in stops at the profile check. A stray call is refused.
  const again = await call('setUsername', { username: 'c-hal-other' }, H)
  assert.equal(again.body.error?.status, 'FAILED_PRECONDITION')
})

test('1.9.x repair path ends with a profile', async () => {
  const I = 'c-ivy'
  // An earlier sign-up claimed the name and stopped before the profile.
  const first = await call('setUsername', { username: 'c-ivy-name' }, I)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(await profile(I), undefined)
  // The next sign-in finds the owned name with a query and never calls
  // setUsername, then writes the profile.
  const found = await findUsernameAsClient(I)
  assert.equal(found, 'c-ivy-name')
  assert.equal(await writeProfileAsClient(I, found), 200)
  assert.equal((await profile(I))?.username, 'c-ivy-name')
  assert.deepEqual(await ownedNames(I), ['c-ivy-name'])
})

test('updateActivity writes lastActive and lastActiveAt', async () => {
  const before = await profile(A)
  const res = await call('updateActivity', { uid: A }, A)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const after = await profile(A)
  assert.ok(after.lastActive > before.lastActive)
  assert.equal(typeof after.lastActiveAt?.toMillis, 'function', 'lastActiveAt is a Timestamp')
  assert.ok(Math.abs(after.lastActiveAt.toMillis() - Date.now()) < 60_000)
})

test('updateTotalWorkoutsAndExercises writes nothing', async () => {
  const before = JSON.stringify(await profile(B))
  const res = await call('updateTotalWorkoutsAndExercises', { uid: B, numWorkouts: 3, numExercises: 12 }, B)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(JSON.stringify(await profile(B)), before)
})
