import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import toast from 'react-hot-toast'
import FriendsList from './FriendsList'
import {
  acceptFriendRequestFrom,
  sendFriendRequestTo,
  deleteFriendship,
  getSuggestedFriends,
} from '../../services/friends'
import { FriendsStatusType } from '../../types'

// A status the test can change under a mounted list, like the listener does.
const h = vi.hoisted(() => ({
  status: 'not_friends' as string,
  subs: new Set<() => void>(),
}))
const setStatus = (status: FriendsStatusType) =>
  act(() => {
    h.status = status
    h.subs.forEach(fn => fn())
  })

vi.mock('../../services/friends', async () => ({
  acceptFriendRequestFrom: vi.fn(async () => {}),
  useFriendships: await import('react').then(
    ({ useSyncExternalStore }) =>
      () =>
        useSyncExternalStore(
          fn => {
            h.subs.add(fn)
            return () => h.subs.delete(fn)
          },
          () => h.status
        )
  ),
  statusWith: () => h.status,
  sendFriendRequestTo: vi.fn(async () => {}),
  deleteFriendship: vi.fn(async () => {}),
  getSuggestedFriends: vi.fn(async () => [
    {
      uid: 'uid-sam',
      username: 'sam',
      displayName: 'Sam Smith',
      photoUrl: '',
      createdAt: 0,
      totalWorkouts: 0,
      totalExercises: 0,
    },
  ]),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  h.status = 'not_friends'
})

const renderList = () =>
  render(
    <MemoryRouter>
      <FriendsList />
    </MemoryRouter>
  )

describe('suggested friends', () => {
  it('flips Add to Requested', async () => {
    renderList()
    fireEvent.click(await screen.findByText('Add'))
    expect(screen.getByText('Requested')).toBeTruthy()
    expect(sendFriendRequestTo).toHaveBeenCalledWith('uid-sam')
  })

  it('goes back to Add when the request fails', async () => {
    vi.mocked(sendFriendRequestTo).mockRejectedValueOnce(new Error('offline'))
    renderList()
    fireEvent.click(await screen.findByText('Add'))

    await waitFor(() => expect(screen.getByText('Add')).toBeTruthy())
    expect(toast.error).toHaveBeenCalledWith('offline', expect.anything())
  })

  it('goes back to Requested when cancelling fails', async () => {
    vi.mocked(deleteFriendship).mockRejectedValueOnce(new Error('offline'))
    renderList()
    fireEvent.click(await screen.findByText('Add'))
    fireEvent.click(screen.getByText('Requested'))

    await waitFor(() => expect(screen.getByText('Requested')).toBeTruthy())
    expect(getSuggestedFriends).toHaveBeenCalledTimes(1)
  })

  it('follows the listener when the other person accepts or declines', async () => {
    setStatus('outgoing')
    renderList()
    await screen.findByText('Requested')

    setStatus('friends')
    fireEvent.click(screen.getByText('Friends'))
    expect(sendFriendRequestTo).not.toHaveBeenCalled()

    setStatus('not_friends')
    expect(screen.getByText('Add')).toBeTruthy()

    setStatus('incoming')
    fireEvent.click(screen.getByText('Accept'))
    expect(acceptFriendRequestFrom).toHaveBeenCalledWith('uid-sam')
  })
})
