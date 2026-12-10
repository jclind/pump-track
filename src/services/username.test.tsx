import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { cacheUsername, getUsername, watchOwnProfile } from './auth'
import { useOwnUsername } from './username'
import { UserProfileDataType } from '../types'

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
