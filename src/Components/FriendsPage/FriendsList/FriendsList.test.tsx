import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import FriendsList from './FriendsList'
import { useFriendList } from '../../../services/friends'

const friend = (n: number) => ({
  friendUID: `uid-${n}`,
  friendUsername: `friend${n}`,
  username: `friend${n}`,
  displayName: `Friend ${n}`,
  photoUrl: '',
  date: 0,
  createdAt: 0,
  totalWorkouts: 0,
  totalExercises: 0,
})

vi.mock('../../../services/friends', () => ({
  useFriendList: vi.fn(),
  removeFriend: vi.fn(),
}))
vi.mock('../../NoDataAnimation/NoDataAnimation', () => ({
  default: () => null,
}))

const renderList = () =>
  render(
    <MemoryRouter>
      <FriendsList setNumFriends={() => {}} />
    </MemoryRouter>
  )

describe('FriendsList', () => {
  it('shows every friend from the listener, with no Load More', () => {
    vi.mocked(useFriendList).mockReturnValue({
      list: [friend(1), friend(2)],
      loading: false,
      error: null,
    })
    renderList()
    expect(screen.getByText('Friend 1')).toBeTruthy()
    expect(screen.getByText('Friend 2')).toBeTruthy()
    expect(screen.queryByText('Load More')).toBeNull()
  })

  it('shows the empty state when there are no friends', () => {
    vi.mocked(useFriendList).mockReturnValue({
      list: [],
      loading: false,
      error: null,
    })
    renderList()
    expect(screen.getByText('No Current Friends')).toBeTruthy()
  })

  it('shows the error when the list fails to load', () => {
    vi.mocked(useFriendList).mockReturnValue({
      list: null,
      loading: false,
      error: "You're offline. This will save when you're back.",
    })
    renderList()
    expect(screen.getByText("Couldn't load friends")).toBeTruthy()
  })
})
