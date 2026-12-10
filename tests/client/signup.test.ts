// The real signupWithGoogle and completeSignup against the emulators and the
// real firestore.rules, so a change to the profile object that the rules
// refuse fails here instead of on every real sign-up.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GoogleAuthProvider, signInWithCredential, signOut } from 'firebase/auth'
import toast from 'react-hot-toast'
import { signupWithGoogle } from '../../src/services/auth'
import { auth } from '../../src/services/firestore'
import { newTestAccount, TestAccount } from '../../src/services/testAccounts'

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

// "Bearer owner" lets the Firestore emulator's REST API skip the rules, for
// seeding and for reading back what the client wrote.
const DOCS =
  'http://127.0.0.1:8085/v1/projects/demo-pump-track/databases/(default)/documents'
const OWNER = { Authorization: 'Bearer owner' }

type Fields = Record<string, { stringValue?: string }>

const readDoc = async (path: string): Promise<Fields | null> => {
  const res = await fetch(`${DOCS}/${path}`, { headers: OWNER })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`read ${path}: ${res.status}`)
  return (await res.json()).fields
}

const seedUsername = async (username: string, uid: string) => {
  const res = await fetch(`${DOCS}/usernames?documentId=${username}`, {
    method: 'POST',
    headers: { ...OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { uid: { stringValue: uid } } }),
  })
  if (!res.ok) throw new Error(`seed ${username}: ${res.status}`)
}

// Each test needs its own Google account, and newTestAccount keys on the
// clock, so add a counter.
let n = 0
const freshAccount = (): TestAccount => {
  const base = newTestAccount()
  n++
  return { ...base, sub: `${base.sub}-${n}`, email: `${n}-${base.email}` }
}

afterEach(async () => {
  vi.clearAllMocks()
  await signOut(auth)
})

describe('sign-up against the emulators', () => {
  it('writes the username and profile for a new user', async () => {
    await signupWithGoogle(freshAccount())
    expect(toast.error).not.toHaveBeenCalled()
    const uid = auth.currentUser?.uid
    expect(uid).toBeTruthy()

    const profile = await readDoc(`userProfileData/${uid}`)
    const username = profile?.username?.stringValue ?? ''
    // The test account's name already ends in six digits.
    expect(username).toMatch(/^newtester\d{6}$/)
    const owner = await readDoc(`usernames/${username}`)
    expect(owner?.uid?.stringValue).toBe(uid)
  })

  it('writes only the profile for a uid that owns an orphan name', async () => {
    const account = freshAccount()
    const token = JSON.stringify({ ...account, email_verified: true })
    const cred = await signInWithCredential(
      auth,
      GoogleAuthProvider.credential(token)
    )
    const uid = cred.user.uid
    await signOut(auth)
    const orphan = `orphan${n}${Date.now().toString().slice(-6)}`
    await seedUsername(orphan, uid)

    await signupWithGoogle(account)
    expect(toast.error).not.toHaveBeenCalled()
    expect(auth.currentUser?.uid).toBe(uid)
    const profile = await readDoc(`userProfileData/${uid}`)
    expect(profile?.username?.stringValue).toBe(orphan)
  })
})
