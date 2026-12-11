// The real cancelFriendRequest against the emulators and the real
// firestore.rules.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signOut } from 'firebase/auth'
import { signupWithGoogle } from '../../src/services/auth'
import {
  FRIEND_CHANGED,
  OFFLINE_CANCEL,
  acceptFriendRequestFrom,
  cancelFriendRequest,
  pairOf,
  resetFriendshipsStore,
  sendFriendRequestTo,
} from '../../src/services/friends'
import { auth } from '../../src/services/firestore'

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

const DOCS =
  'http://127.0.0.1:8085/v1/projects/demo-pump-track/databases/(default)/documents'
const statusOf = async (pairId: string) => {
  const res = await fetch(`${DOCS}/friendships/${pairId}`, {
    headers: { Authorization: 'Bearer owner' },
  })
  if (res.status === 404) return null
  return (await res.json()).fields.status.stringValue
}

let n = 0
const account = (name: string) => {
  const id = `f${Date.now()}${n++}`
  return { sub: `sub-${id}`, email: `${id}@example.com`, name }
}
const signIn = async (who: ReturnType<typeof account>) => {
  await signupWithGoogle(who)
  return auth.currentUser!.uid
}
const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  resetFriendshipsStore()
  await signOut(auth)
})

// Sam asks Kim, and stays signed in as Sam.
const samAsksKim = async () => {
  const [sam, kim] = [account('Sam Lee'), account('Kim Park')]
  const kimUid = await signIn(kim)
  await signOut(auth)
  const samUid = await signIn(sam)
  await sendFriendRequestTo(kimUid)
  return { sam, kim, samUid, kimUid, pair: pairOf(samUid, kimUid) }
}

it('cancels a request, and again without an error', async () => {
  const { kimUid, pair } = await samAsksKim()
  expect(await statusOf(pair)).toBe('pending')
  await cancelFriendRequest(kimUid)
  expect(await statusOf(pair)).toBeNull()
  await cancelFriendRequest(kimUid)
})

it('a cancel sent right after the request still cancels it', async () => {
  const { kimUid, pair } = await samAsksKim()
  await cancelFriendRequest(kimUid)
  const sending = sendFriendRequestTo(kimUid)
  await cancelFriendRequest(kimUid)
  await sending
  expect(await statusOf(pair)).toBeNull()
})

it('keeps a friend who accepted first', async () => {
  const { sam, kim, samUid, kimUid, pair } = await samAsksKim()
  await signOut(auth)
  await signIn(kim)
  await acceptFriendRequestFrom(samUid)
  await signOut(auth)
  await signIn(sam)
  await expect(cancelFriendRequest(kimUid)).rejects.toThrow(FRIEND_CHANGED)
  expect(await statusOf(pair)).toBe('accepted')
})

it('offline, it says so and sends nothing later', async () => {
  const { kimUid, pair } = await samAsksKim()
  vi.stubGlobal('navigator', { onLine: false })
  await expect(cancelFriendRequest(kimUid)).rejects.toThrow(OFFLINE_CANCEL)
  vi.unstubAllGlobals()
  expect(await statusOf(pair)).toBe('pending')
})
