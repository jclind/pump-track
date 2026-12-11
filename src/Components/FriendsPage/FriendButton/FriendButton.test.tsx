import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import toast from 'react-hot-toast'
import FriendButton from './FriendButton'
import {
  acceptFriendRequestFrom,
  cancelFriendRequest,
  deleteFriendship,
  sendFriendRequestTo,
} from '../../../services/friends'
import { resetTaps } from '../../../util/friendTap'
import { FriendsStatusType } from '../../../types'

vi.mock('../../../services/friends', () => ({
  acceptFriendRequestFrom: vi.fn(async () => {}),
  cancelFriendRequest: vi.fn(async () => {}),
  deleteFriendship: vi.fn(async () => {}),
  sendFriendRequestTo: vi.fn(async () => {}),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

const button = (status: FriendsStatusType, onProfile = false) => (
  <FriendButton
    uid='uid-sam'
    name='Sam Smith'
    status={status}
    onProfile={onProfile}
  />
)
const tap = (text: string) => fireEvent.click(screen.getByText(text))

beforeEach(() => {
  vi.clearAllMocks()
  resetTaps()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('FriendButton', () => {
  it('adds by uid, which works with no signal', () => {
    render(button('not_friends'))
    tap('Add')
    expect(sendFriendRequestTo).toHaveBeenCalledWith('uid-sam')
  })

  it('says why when a write fails', async () => {
    vi.mocked(sendFriendRequestTo).mockRejectedValueOnce(new Error('offline'))
    render(button('not_friends'))
    tap('Add')
    await act(async () => {})
    expect(toast.error).toHaveBeenCalledWith('offline', expect.anything())
  })

  it('accepts a request', () => {
    render(button('incoming'))
    tap('Accept')
    expect(acceptFriendRequestFrom).toHaveBeenCalledWith('uid-sam')
    expect(screen.queryByText('Decline')).toBeNull()
  })

  it('offers Decline on a profile', () => {
    render(button('incoming', true))
    tap('Decline')
    expect(deleteFriendship).toHaveBeenCalledWith('uid-sam')
  })

  it('cancels a request from its menu, not on the first tap', () => {
    render(button('outgoing'))
    tap('Requested')
    expect(cancelFriendRequest).not.toHaveBeenCalled()
    tap('Cancel request')
    expect(cancelFriendRequest).toHaveBeenCalledWith('uid-sam')
    expect(deleteFriendship).not.toHaveBeenCalled()
    expect(screen.queryByText('Cancel request')).toBeNull()
  })

  it('removes a friend only after confirming', () => {
    render(button('friends'))
    tap('Friends')
    tap('Remove friend')
    vi.advanceTimersByTime(600)
    expect(deleteFriendship).not.toHaveBeenCalled()
    tap('Remove Sam')
    expect(deleteFriendship).toHaveBeenCalledWith('uid-sam')
  })

  it('keeps a friend on Keep', () => {
    render(button('friends'))
    tap('Friends')
    screen.getByText('Remove friend').focus()
    tap('Remove friend')
    expect(screen.getByText('Keep')).toHaveFocus()
    tap('Keep')
    expect(screen.queryByText('Keep')).toBeNull()
    expect(screen.getByText('Friends')).toHaveFocus()
    expect(deleteFriendship).not.toHaveBeenCalled()
  })

  it("a double tap doesn't remove a friend", () => {
    render(button('friends'))
    tap('Friends')
    tap('Remove friend')
    vi.advanceTimersByTime(200)
    tap('Remove Sam')
    expect(deleteFriendship).not.toHaveBeenCalled()
  })

  it("a double tap on one person doesn't act on the next", () => {
    const { rerender } = render(button('incoming'))
    tap('Accept')
    rerender(
      <FriendButton uid='uid-kim' name='Kim' status='incoming' key='kim' />
    )
    vi.advanceTimersByTime(200)
    tap('Accept')
    expect(acceptFriendRequestFrom).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(400)
    tap('Accept')
    expect(acceptFriendRequestFrom).toHaveBeenLastCalledWith('uid-kim')
  })

  it("a double tap on Add doesn't open the Requested menu", () => {
    const { rerender } = render(button('not_friends'))
    tap('Add')
    rerender(button('outgoing'))
    tap('Requested')
    expect(screen.queryByText('Cancel request')).toBeNull()
  })

  it('closes the menu on Escape and on a tap outside', () => {
    render(button('friends'))
    tap('Friends')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('Remove friend')).toBeNull()
    expect(screen.getByText('Friends')).toHaveFocus()

    tap('Friends')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByText('Remove friend')).toBeNull()
  })

  it('closes the menu when the focus moves on', () => {
    render(button('friends'))
    tap('Friends')
    fireEvent.blur(screen.getByText('Remove friend'), {
      relatedTarget: document.body,
    })
    expect(screen.queryByText('Remove friend')).toBeNull()
  })

  it('names the person for screen readers', () => {
    const { rerender } = render(button('not_friends'))
    expect(screen.getByRole('button', { name: 'Add Sam Smith' })).toBeTruthy()
    rerender(button('incoming', true))
    for (const name of ['Accept Sam Smith', 'Decline Sam Smith']) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
    rerender(button('friends'))
    expect(
      screen.getByRole('button', { name: 'Friends, Sam Smith' })
    ).toBeTruthy()
  })

  it('a menu left open closes when the status changes', () => {
    const { rerender } = render(button('outgoing'))
    tap('Requested')
    rerender(button('friends'))
    expect(screen.queryByText('Cancel request')).toBeNull()
    expect(screen.queryByText('Remove friend')).toBeNull()
  })
})
