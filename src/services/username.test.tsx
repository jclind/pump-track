import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { cacheUsername, getUsername, watchOwnProfile } from './auth'
import { forgetProfile } from './friends'
import {
  USERNAME_FAILED,
  USERNAME_OFFLINE,
  USERNAME_TAKEN,
  changeUsername,
  useOwnUsername,
} from './username'
import { UserProfileDataType } from '../types'

const h = vi.hoisted(() => ({
  // What the save throws, and what the server holds after it.
  error: null as unknown,
  server: {} as Record<string, unknown> | null,
}))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => path.join('/'),
  runTransaction: async () => {
    throw h.error
  },
  getDocFromServer: async (path: string) => {
    if (!h.server) throw new Error('no signal')
    const data = h.server[path]
    return { exists: () => !!data, data: () => data }
  },
}))
vi.mock('./firestore', () => ({ auth: { currentUser: { uid: 'u1' } }, db: {} }))
vi.mock('./auth', () => ({
  cacheUsername: vi.fn(),
  getUsername: vi.fn(async () => 'sam'),
  watchOwnProfile: vi.fn(),
}))
vi.mock('./friends', () => ({ forgetProfile: vi.fn() }))
vi.mock('./sync', () => ({ isOffline: () => false }))

let send: Parameters<typeof watchOwnProfile>[0]
const stop = vi.fn()
const named = (username: string) => ({ username }) as UserProfileDataType
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(watchOwnProfile).mockImplementation(onProfile => {
    send = onProfile
    return stop
  })
})

describe('useOwnUsername', () => {
  it('starts from the saved name and follows a change made elsewhere', async () => {
    const { result, unmount } = renderHook(() => useOwnUsername())
    expect(result.current).toBe('')
    await act(async () => {})
    expect(result.current).toBe('sam')

    act(() => send(named('liftking'), false))
    expect(result.current).toBe('liftking')
    expect(cacheUsername).toHaveBeenCalledWith('u1', 'liftking')

    unmount()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("ignores the local copy, which can hold the name you just left", async () => {
    vi.mocked(getUsername).mockResolvedValueOnce('liftking')
    const { result } = renderHook(() => useOwnUsername())
    await act(async () => {})
    act(() => send(named('sam'), true))
    expect(result.current).toBe('liftking')
    expect(cacheUsername).not.toHaveBeenCalled()
  })
})

describe('changeUsername when the save throws', () => {
  const coded = (code: string) => Object.assign(new Error(code), { code })
  const yours = {
    'userProfileData/u1': { username: 'new' },
    'usernames/new': { uid: 'u1' },
  }
  const taken = {
    'userProfileData/u1': { username: 'sam' },
    'usernames/new': { uid: 'u2' },
  }
  const free = { 'userProfileData/u1': { username: 'sam' } }
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it.each(['unavailable', 'deadline-exceeded', 'permission-denied'])(
    'counts as saved if the server has it (%s)',
    async code => {
      Object.assign(h, { error: coded(code), server: yours })
      await changeUsername('new')
      expect(cacheUsername).toHaveBeenCalledWith('u1', 'new')
      expect(forgetProfile).toHaveBeenCalledWith('u1')
    }
  )

  it.each([
    ['permission-denied', taken, USERNAME_TAKEN],
    ['aborted', taken, USERNAME_TAKEN],
    ['permission-denied', free, USERNAME_FAILED],
    ['unavailable', free, USERNAME_OFFLINE],
    ['unavailable', null, USERNAME_OFFLINE],
  ])('%s says the right thing', async (code, server, message) => {
    Object.assign(h, { error: coded(code), server })
    await expect(changeUsername('new')).rejects.toThrow(message)
    expect(cacheUsername).not.toHaveBeenCalled()
  })
})
