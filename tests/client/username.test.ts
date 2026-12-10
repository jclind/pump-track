// The real changeUsername and searchPeople against the emulators and the
// real firestore.rules.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signOut } from 'firebase/auth'
import { getUserData, isOwnUsername, signupWithGoogle } from '../../src/services/auth'
import { searchPeople } from '../../src/services/friends'
import { auth } from '../../src/services/firestore'
import {
  USERNAME_NO_MORE,
  USERNAME_OFFLINE,
  USERNAME_TAKEN,
  changeUsername,
} from '../../src/services/username'

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

const DOCS =
  'http://127.0.0.1:8085/v1/projects/demo-pump-track/databases/(default)/documents'
const OWNER = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }
const admin = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(`${DOCS}/${path}`, { headers: OWNER, ...init })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return (await res.json()).fields
}
const claim = (name: string, uid: string) =>
  admin(`usernames?documentId=${name}`, {
    method: 'POST',
    body: JSON.stringify({ fields: { uid: { stringValue: uid } } }),
  })
const ownerOf = async (name: string) =>
  (await admin(`usernames/${name}`))?.uid?.stringValue

// Letters only, so each run's names are new and nothing looks like a number.
let n = 0
const tag = () =>
  (Date.now() * 100 + n++)
    .toString()
    .slice(-9)
    .replace(/\d/g, d => 'abcdefghij'[Number(d)])

const signUp = async (name: string) => {
  const id = tag()
  await signupWithGoogle({ sub: `sub-${id}`, email: `${id}@example.com`, name })
  return auth.currentUser!.uid
}
const profile = () => admin(`userProfileData/${auth.currentUser!.uid}`)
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
  vi.restoreAllMocks()
  await signOut(auth)
})

describe('sign-up names', () => {
  it('two people with one name get it plain, then numbered', async () => {
    const name = `Sam ${tag()}`
    const plain = name.toLowerCase().replace(' ', '')
    await signUp(name)
    expect((await profile()).username.stringValue).toBe(plain)
    await signUp(name)
    expect((await profile()).username.stringValue).toBe(`${plain}2`)
  })
})

describe('changeUsername', () => {
  it('moves you to the new name and keeps the old one', async () => {
    const first = `sam${tag()}`
    const uid = await signUp(first)
    const next = `lift${tag()}`
    await changeUsername(next)
    expect((await profile()).username.stringValue).toBe(next)
    expect(await ownerOf(next)).toBe(uid)
    expect(await ownerOf(first)).toBe(uid)
    expect(await isOwnUsername(first)).toBe(true)
    expect((await getUserData(first))?.username).toBe(next)

    await changeUsername(first)
    expect((await profile()).username.stringValue).toBe(first)
    expect((await profile()).usernameChanges.integerValue).toBe('2')
  })

  it("won't take someone else's", async () => {
    const taken = `kim${tag()}`
    await claim(taken, 'someone')
    const uid = await signUp(`sam${tag()}`)
    const before = await profile()
    await expect(changeUsername(taken)).rejects.toThrow(USERNAME_TAKEN)
    expect(await profile()).toEqual(before)
    expect(await ownerOf(taken)).not.toBe(uid)
  })

  it('a second save of the same name changes nothing', async () => {
    await signUp(`sam${tag()}`)
    const next = `lift${tag()}`
    await changeUsername(next)
    await changeUsername(next)
    expect((await profile()).usernameChanges.integerValue).toBe('1')
  })

  it('two tabs saving one name at once both succeed, counted once', async () => {
    await signUp(`sam${tag()}`)
    const next = `lift${tag()}`
    await Promise.all([changeUsername(next), changeUsername(next)])
    expect((await profile()).username.stringValue).toBe(next)
    expect((await profile()).usernameChanges.integerValue).toBe('1')
  })

  it('stops at the cap', async () => {
    const uid = await signUp(`sam${tag()}`)
    await admin(
      `userProfileData/${uid}?updateMask.fieldPaths=usernameChanges`,
      {
        method: 'PATCH',
        body: JSON.stringify({ fields: { usernameChanges: { integerValue: 20 } } }),
      }
    )
    await expect(changeUsername(`lift${tag()}`)).rejects.toThrow(USERNAME_NO_MORE)
  })

  it('says so with no signal', async () => {
    await signUp(`sam${tag()}`)
    vi.stubGlobal('navigator', { onLine: false })
    await expect(changeUsername(`lift${tag()}`)).rejects.toThrow(USERNAME_OFFLINE)
  })
})

it('a person is found by real name, old username and new username', async () => {
  const id = tag()
  const uid = await signUp(`Robin ${id[0].toUpperCase()}${id.slice(1)}`)
  const next = `lift${tag()}`
  await changeUsername(next)
  await signOut(auth)
  await signUp(`sam${tag()}`)
  for (const text of [`robin ${id}`, `robin${id}`, next, `@${next}`]) {
    const found = await searchPeople(text)
    expect(found.map(p => p.uid), text).toEqual([uid])
    expect(found[0].username).toBe(next)
  }
})

it("a real name is found when none of the person's usernames start with it", async () => {
  const uid = await signUp(`sam${tag()}`)
  const id = tag()
  await admin(`userProfileData/${uid}?updateMask.fieldPaths=displayName`, {
    method: 'PATCH',
    body: JSON.stringify({
      fields: { displayName: { stringValue: `Zoë ${id[0].toUpperCase()}${id.slice(1)}` } },
    }),
  })
  await signOut(auth)
  await signUp(`kim${tag()}`)
  expect((await searchPeople(`zoë ${id}`)).map(p => p.uid)).toEqual([uid])
})
