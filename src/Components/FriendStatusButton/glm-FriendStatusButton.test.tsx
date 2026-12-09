import React, { useEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import FriendStatusButton from './FriendStatusButton'
import {
  addFriend,
  acceptFriendRequest,
  cancelFriendRequest,
} from '../../services/friends'
import { FriendsStatusType } from '../../types'
import toast from 'react-hot-toast'

vi.mock('../../services/friends', () => ({
  addFriend: vi.fn(async () => {}),
  acceptFriendRequest: vi.fn(async () => {}),
  cancelFriendRequest: vi.fn(async () => {}),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

const StatusHarness = ({ initial }: { initial: FriendsStatusType }) => {
  const [status, setStatus] = useState<FriendsStatusType | null>(initial)
  if (!status) return <div>reset</div>
  return (
    <FriendStatusButton
      friendshipStatus={status}
      setFriendshipStatus={setStatus}
      accountUsername='sam'
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('FriendStatusButton', () => {
  it('offers to add a friend and flips to requested on click', async () => {
    render(<StatusHarness initial='not_friends' />)
    expect(screen.getByRole('button')).toHaveTextContent('add friend')

    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByRole('button')).toHaveTextContent('requested')
    expect(addFriend).toHaveBeenCalledWith('sam')
  })

  it('cancels an outgoing request on click', async () => {
    render(<StatusHarness initial='outgoing' />)
    expect(screen.getByRole('button')).toHaveTextContent('requested')

    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByRole('button')).toHaveTextContent('add friend')
    // By username; cancelFriendRequest resolves the UID the cloud call needs.
    expect(cancelFriendRequest).toHaveBeenCalledWith('sam')
  })

  it('rolls back to requested when cancelling fails', async () => {
    vi.mocked(cancelFriendRequest).mockRejectedValueOnce('offline')
    render(<StatusHarness initial='outgoing' />)

    fireEvent.click(screen.getByRole('button'))
    await waitFor(() =>
      expect(screen.getByRole('button')).toHaveTextContent('requested')
    )
  })

  it('rolls back to add friend when the request fails', async () => {
    vi.mocked(addFriend).mockRejectedValueOnce(new Error('offline'))
    render(<StatusHarness initial='not_friends' />)

    fireEvent.click(screen.getByRole('button'))
    await waitFor(() =>
      expect(screen.getByRole('button')).toHaveTextContent('add friend')
    )
    // A string, since react-hot-toast can't render an Error object
    expect(toast.error).toHaveBeenCalledWith('offline', expect.anything())
  })

  it('rolls back to accept request when accepting fails', async () => {
    vi.mocked(acceptFriendRequest).mockRejectedValueOnce(new Error('offline'))
    render(<StatusHarness initial='incoming' />)

    fireEvent.click(screen.getByRole('button'))
    await waitFor(() =>
      expect(screen.getByRole('button')).toHaveTextContent('accept request')
    )
  })

  it('a refused accept leaves a newer live status alone', async () => {
    let refuse: (error: Error) => void = () => {}
    vi.mocked(acceptFriendRequest).mockReturnValueOnce(
      new Promise((_, reject) => {
        refuse = reject
      })
    )
    const LiveHarness = ({ live }: { live: FriendsStatusType }) => {
      const [status, setStatus] = useState<FriendsStatusType | null>(live)
      useEffect(() => setStatus(live), [live])
      return (
        <FriendStatusButton
          friendshipStatus={status!}
          setFriendshipStatus={setStatus}
          accountUsername='sam'
        />
      )
    }
    const { rerender } = render(<LiveHarness live='incoming' />)
    fireEvent.click(screen.getByRole('button'))
    // Sam cancels the request before the accept is refused.
    rerender(<LiveHarness live='not_friends' />)
    await act(async () => refuse(new Error('changed')))
    expect(screen.getByRole('button')).toHaveTextContent('add friend')
  })

  it('accepts an incoming request on click', async () => {
    render(<StatusHarness initial='incoming' />)
    expect(screen.getByRole('button')).toHaveTextContent('accept request')

    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByRole('button')).toHaveTextContent('friends')
    expect(acceptFriendRequest).toHaveBeenCalledWith('sam')
  })

  it('does nothing when already friends', () => {
    render(<StatusHarness initial='friends' />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveTextContent('friends')
    expect(addFriend).not.toHaveBeenCalled()
    expect(acceptFriendRequest).not.toHaveBeenCalled()
    expect(cancelFriendRequest).not.toHaveBeenCalled()
  })
})
