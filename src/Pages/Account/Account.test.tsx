import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import Account from './Account'
import { getUserData, isOwnUsername, watchOwnProfile } from '../../services/auth'
import { FriendsStatusType } from '../../types'
import toast from 'react-hot-toast'

// A status the test can change under a mounted page, like the listener does.
const h = vi.hoisted(() => ({
  status: 'not_friends' as string,
  incoming: [] as unknown[],
  subs: new Set<() => void>(),
}))
const setStatus = (status: FriendsStatusType) =>
  act(() => {
    h.status = status
    h.subs.forEach(fn => fn())
  })

// LastWorkout imports the tracker service, which reaches Firebase
vi.mock('../../services/firestore', () => ({
  auth: { currentUser: null },
  db: {},
  firebaseFunctions: {},
}))
vi.mock('../../services/auth', () => ({
  getUserData: vi.fn(async () => null),
  isOwnUsername: vi.fn(async (name: string) => name === 'sam'),
  watchOwnProfile: vi.fn(() => () => {}),
}))
vi.mock('../../services/friends', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    getNumberOfFriends: vi.fn(async () => 0),
    acceptFriendRequestFrom: vi.fn(),
    cancelFriendRequest: vi.fn(),
    deleteFriendship: vi.fn(),
    sendFriendRequestTo: vi.fn(),
    useFriendships: () => ({ ready: true, loaded: true, friends: [], incoming: h.incoming }),
    useFriendship: (name: string | null) => {
      const status = useSyncExternalStore(
        fn => {
          h.subs.add(fn)
          return () => h.subs.delete(fn)
        },
        () => h.status
      )
      return name ? { uid: `uid-${name}`, status } : null
    },
  }
})
vi.mock('../../services/username', () => ({ changeUsername: vi.fn() }))
// Only your own page shows this, and it fetches data of its own.
vi.mock('../../Components/LastWorkout/LastWorkout', () => ({
  default: () => null,
}))
vi.mock('../../Components/NoDataAnimation/NoDataAnimation', () => ({
  default: () => null,
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

describe('Account', () => {
  it('shows User not found for an unknown username', async () => {
    render(
      <MemoryRouter initialEntries={['/user/nobody']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )

    expect(await screen.findByText('User not found')).toBeTruthy()
    expect(screen.getByRole('link', { name: /back to home/i })).toHaveAttribute(
      'href',
      '/'
    )
    expect(screen.queryByText(/add friend/i)).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the button follows the other person without a refresh', async () => {
    vi.mocked(getUserData).mockResolvedValue({
      username: 'kim',
      displayName: 'Kim',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    })
    setStatus('outgoing')
    render(
      <MemoryRouter initialEntries={['/user/kim']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    expect(await screen.findByText('Requested')).toBeTruthy()

    // Kim declines, then sends one back, then it's accepted elsewhere.
    setStatus('not_friends')
    expect(screen.getByText('Add friend')).toBeTruthy()
    setStatus('incoming')
    expect(screen.getByText('Accept')).toBeTruthy()
    expect(screen.getByText('Decline')).toBeTruthy()
    setStatus('friends')
    expect(screen.queryByText('Accept')).toBeNull()
    expect(screen.getByRole('button', { name: /^Friends, / })).toBeTruthy()
  })

  it("a read that failed isn't shown as User not found, and retries", async () => {
    vi.mocked(getUserData).mockReset()
    vi.mocked(getUserData).mockResolvedValueOnce(undefined)
    vi.mocked(getUserData).mockResolvedValueOnce({
      username: 'kim',
      displayName: 'Kim',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    })
    render(
      <MemoryRouter initialEntries={['/user/kim']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    await waitFor(() => expect(getUserData).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.queryByText('User not found')).toBeNull()

    window.dispatchEvent(new Event('online'))
    expect(await screen.findByText('Kim')).toBeTruthy()
  })

  it('your own workout count updates while the page is open', async () => {
    const sam = {
      username: 'sam',
      displayName: 'Sam',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 41,
      totalExercises: 0,
    }
    let send: Parameters<typeof watchOwnProfile>[0] | undefined
    const stop = vi.fn()
    vi.mocked(getUserData).mockReset()
    vi.mocked(getUserData).mockResolvedValueOnce(sam)
    vi.mocked(watchOwnProfile).mockImplementationOnce(onProfile => {
      send = onProfile
      return stop
    })
    const { unmount } = render(
      <MemoryRouter initialEntries={['/user/sam']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    expect(await screen.findByText('41')).toBeTruthy()
    expect(screen.queryByLabelText('Friend request waiting')).toBeNull()
    // The count can show before the page starts watching the profile.
    await waitFor(() => expect(send).toBeTypeOf('function'))

    act(() => send!({ ...sam, totalWorkouts: 42 }, false))
    expect(screen.getByText('42')).toBeTruthy()
    expect(screen.queryByText('41')).toBeNull()

    unmount()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('an old username of yours still opens your page', async () => {
    vi.mocked(isOwnUsername).mockResolvedValueOnce(true)
    vi.mocked(getUserData).mockReset()
    vi.mocked(getUserData).mockResolvedValueOnce({
      username: 'sam',
      displayName: 'Sam',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    })
    render(
      <MemoryRouter initialEntries={['/user/oldsam']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    expect(
      await screen.findByRole('button', { name: '@sam, change username' })
    ).toBeTruthy()
    expect(screen.queryByText(/add friend/i)).toBeNull()
  })

  it("doesn't watch someone else's profile", async () => {
    vi.mocked(watchOwnProfile).mockClear()
    vi.mocked(getUserData).mockResolvedValueOnce({
      username: 'kim',
      displayName: 'Kim',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    })
    render(
      <MemoryRouter initialEntries={['/user/kim']}>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    await screen.findByText('Kim')
    expect(watchOwnProfile).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /change username/ })).toBeNull()
  })

  it("never shows one person's profile at another's address", async () => {
    vi.mocked(getUserData).mockReset()
    vi.mocked(getUserData).mockResolvedValueOnce({
      username: 'kim',
      displayName: 'Kim',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    })
    // The second profile can't load.
    vi.mocked(getUserData).mockResolvedValueOnce(undefined)
    render(
      <MemoryRouter initialEntries={['/user/kim']}>
        <Link to='/user/lee'>go</Link>
        <Routes>
          <Route path='/user/:username' element={<Account />} />
        </Routes>
      </MemoryRouter>
    )
    await screen.findByText('Kim')
    fireEvent.click(screen.getByText('go'))
    await waitFor(() => expect(getUserData).toHaveBeenLastCalledWith('lee'))
    await act(async () => {})
    expect(screen.queryByText('Kim')).toBeNull()
  })
})
