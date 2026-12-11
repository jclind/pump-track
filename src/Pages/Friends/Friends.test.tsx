import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import Friends from './Friends'
import FriendsTab from '../../Components/FriendsPage/FriendsTab/FriendsTab'
import RequestsTab from '../../Components/FriendsPage/RequestsTab/RequestsTab'
import FindTab from '../../Components/FriendsPage/FindTab/FindTab'
import {
  acceptFriendRequestFrom,
  cancelFriendRequest,
  deleteFriendship,
  getSuggestedFriends,
  searchPeople,
  sendFriendRequestTo,
} from '../../services/friends'
import { resetTaps } from '../../util/friendTap'

type Kind = 'friends' | 'incoming' | 'outgoing'
const friend = (name: string, totalWorkouts = 0) => ({
  friendUID: `uid-${name.toLowerCase()}`,
  friendUsername: name.toLowerCase(),
  username: name.toLowerCase(),
  displayName: name,
  photoUrl: '',
  date: 0,
  createdAt: 0,
  totalWorkouts,
  totalExercises: 0,
})
type Friend = ReturnType<typeof friend>
const person = (name: string) => ({
  ...friend(name),
  uid: `uid-${name.toLowerCase()}`,
})

const h = vi.hoisted(() => ({
  lists: {} as Record<string, unknown>,
  errors: {} as Record<string, string>,
  loaded: true,
}))
const setLists = (lists: Partial<Record<Kind, Friend[] | null>>) => {
  h.lists = { friends: [], incoming: [], outgoing: [], ...lists }
}

// You're me, and used to be oldme.
vi.mock('../../services/auth', () => ({
  isOwnUsername: async (name: string) =>
    name === 'offline' ? undefined : ['me', 'oldme'].includes(name),
}))
vi.mock('../../services/friends', () => ({
  useFriendList: (kind: string) => ({
    list: h.lists[kind],
    loading: h.lists[kind] === null && !h.errors[kind],
    error: h.errors[kind] ?? null,
  }),
  useFriendships: () => ({
    ready: true,
    loaded: h.loaded,
    friends: h.lists.friends ?? [],
    incoming: h.lists.incoming ?? [],
    outgoing: h.lists.outgoing ?? [],
  }),
  statusWith: (
    store: Record<string, { friendUID: string }[]>,
    uid: string
  ) =>
    ['friends', 'incoming', 'outgoing'].find(kind =>
      store[kind]?.some(p => p.friendUID === uid)
    ) ?? 'not_friends',
  loadErrorMessage: (error: Error) => error.message,
  getOwnProfile: async () => person('Me'),
  getSuggestedFriends: vi.fn(),
  searchPeople: vi.fn(),
  acceptFriendRequestFrom: vi.fn(async () => {}),
  cancelFriendRequest: vi.fn(async () => {}),
  deleteFriendship: vi.fn(async () => {}),
  sendFriendRequestTo: vi.fn(async () => {}),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  resetTaps()
  setLists({})
  h.errors = {}
  h.loaded = true
  vi.mocked(getSuggestedFriends).mockResolvedValue([])
  vi.mocked(searchPeople).mockResolvedValue([])
})

const open = async (path = '/user/me/friends') => {
  const page = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path='/' element={<div>home</div>} />
        <Route path='/user/:username/friends' element={<Friends />}>
          <Route index element={<FriendsTab />} />
          <Route path='requests' element={<RequestsTab />} />
          <Route path='find' element={<FindTab />} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
  await act(async () => {})
  return page
}
const link = (name: string | RegExp) => screen.getByRole('link', { name })

describe('Friends page', () => {
  it('counts friends and waiting requests on the tabs', async () => {
    setLists({
      friends: [friend('Sam'), friend('Kim')],
      incoming: [friend('Lee')],
    })
    await open()
    expect(link('Friends 2')).toHaveAttribute('aria-current', 'page')
    expect(link(/^Requests\s*1$/)).toHaveAttribute(
      'href',
      '/user/me/friends/requests'
    )
    expect(link('Find')).toHaveAttribute('href', '/user/me/friends/find')
  })

  it("sends you home from someone else's address", async () => {
    setLists({ friends: [friend('Sam')] })
    await open('/user/sam/friends')
    expect(screen.getByText('home')).toBeTruthy()
  })
})

describe('Friends page addresses', () => {
  it.each(['oldme', 'offline'])('stays put at /user/%s', async name => {
    setLists({ friends: [friend('Sam')] })
    await open(`/user/${name}/friends`)
    expect(screen.getByText('Sam')).toBeTruthy()
    expect(link('Find')).toHaveAttribute('href', `/user/${name}/friends/find`)
  })
})

describe('Friends tab', () => {
  it('lists each friend with their workouts and a link to their profile', async () => {
    setLists({ friends: [friend('Sam', 1204), friend('Kim', 1)] })
    await open()
    expect(screen.getByText('1,204 workouts')).toBeTruthy()
    expect(screen.getByText('1 workout')).toBeTruthy()
    expect(link(/Sam/)).toHaveAttribute('href', '/user/sam')
  })

  it('removes a friend from the dots, after asking', async () => {
    setLists({ friends: [friend('Sam')] })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'More for Sam' }))
    fireEvent.click(screen.getByText('Remove friend'))
    expect(deleteFriendship).not.toHaveBeenCalled()
    resetTaps()
    fireEvent.click(screen.getByText('Remove Sam'))
    expect(deleteFriendship).toHaveBeenCalledWith('uid-sam')
  })

  it('points an empty list at Find', async () => {
    await open()
    expect(screen.getByText('No friends yet')).toBeTruthy()
    fireEvent.click(link('Find people'))
    await act(async () => {})
    expect(screen.getByLabelText('Name or username')).toBeTruthy()
  })

  it('shows placeholders while loading', async () => {
    setLists({ friends: null })
    const { container } = await open()
    expect(container.querySelectorAll('.person-row')).toHaveLength(3)
    expect(screen.queryByText('No friends yet')).toBeNull()
  })

  it('says why the list failed to load', async () => {
    setLists({ friends: null })
    h.errors.friends = "You're offline, so this didn't load."
    await open()
    expect(screen.getByText("Couldn't load friends")).toBeTruthy()
    expect(screen.getByText(/offline/)).toBeTruthy()
  })
})

describe('Requests tab', () => {
  const requests = '/user/me/friends/requests'

  it('accepts and declines', async () => {
    setLists({ incoming: [friend('Sam')] })
    await open(requests)
    fireEvent.click(screen.getByText('Accept'))
    expect(acceptFriendRequestFrom).toHaveBeenCalledWith('uid-sam')
    resetTaps()
    fireEvent.click(screen.getByText('Decline'))
    expect(deleteFriendship).toHaveBeenCalledWith('uid-sam')
  })

  it('cancels a sent request', async () => {
    setLists({ outgoing: [friend('Sam')] })
    await open(requests)
    expect(screen.getByText('Sent')).toBeTruthy()
    fireEvent.click(screen.getByText('Cancel'))
    expect(cancelFriendRequest).toHaveBeenCalledWith('uid-sam')
  })

  it('shows placeholders, not "No requests", while loading', async () => {
    setLists({ incoming: null })
    const { container } = await open(requests)
    expect(container.querySelectorAll('.person-row')).toHaveLength(3)
    expect(screen.queryByText('No requests')).toBeNull()
  })

  it('has a message for no requests', async () => {
    await open(requests)
    expect(screen.getByText('No requests')).toBeTruthy()
  })

  it('shows an error over a half-loaded tab', async () => {
    setLists({ outgoing: null })
    h.errors.outgoing = 'offline'
    await open(requests)
    expect(screen.getByText("Couldn't load requests")).toBeTruthy()
  })
})

describe('Find tab', () => {
  const find = '/user/me/friends/find'
  const type = async (text: string) => {
    fireEvent.change(screen.getByLabelText('Name or username'), {
      target: { value: text },
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
  }

  it('suggests people to add', async () => {
    vi.mocked(getSuggestedFriends).mockResolvedValue([person('Sam')])
    await open(find)
    fireEvent.click(screen.getByText('Add'))
    expect(sendFriendRequestTo).toHaveBeenCalledWith('uid-sam')
  })

  it('a suggestion shows where you stand with them', async () => {
    vi.mocked(getSuggestedFriends).mockResolvedValue([person('Sam')])
    setLists({ outgoing: [friend('Sam')] })
    await open(find)
    expect(screen.getByText('Requested')).toBeTruthy()
  })

  it('finds a stranger by name', async () => {
    vi.mocked(searchPeople).mockResolvedValue([person('Robin')])
    await open(find)
    await type('rob')
    expect(searchPeople).toHaveBeenCalledWith('rob')
    expect(link(/Robin/)).toHaveAttribute('href', '/user/robin')
    expect(screen.getByText('@robin')).toBeTruthy()
  })

  it('finds people you know by any part of their name, once each', async () => {
    const sam = { ...friend('Sam'), displayName: 'Sam Smith' }
    setLists({ friends: [sam] })
    await open(find)
    await type('smith')
    expect(screen.getAllByText('Sam Smith')).toHaveLength(1)

    vi.mocked(searchPeople).mockResolvedValue([
      { ...person('Sam'), displayName: 'Sam Smith' },
    ])
    await type('sam')
    expect(screen.getAllByText('Sam Smith')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Friends, Sam Smith' })).toBeTruthy()
  })

  it('finds people you know by username', async () => {
    const sam = { ...friend('Sam'), username: 'liftking' }
    setLists({ friends: [sam] })
    await open(find)
    await type('@Lift')
    expect(screen.getByText('@liftking')).toBeTruthy()
    await type('@')
    expect(screen.queryByText('@liftking')).toBeNull()
  })

  it("offers no button until it knows where you stand", async () => {
    vi.mocked(getSuggestedFriends).mockResolvedValue([person('Sam')])
    h.loaded = false
    await open(find)
    expect(screen.getByText('Sam')).toBeTruthy()
    expect(screen.queryByText('Add')).toBeNull()
  })

  it("loads suggestions that failed once there's signal", async () => {
    vi.mocked(getSuggestedFriends).mockResolvedValueOnce(undefined)
    await open(find)
    expect(screen.getByText("Couldn't load suggestions")).toBeTruthy()
    vi.mocked(getSuggestedFriends).mockResolvedValueOnce([person('Sam')])
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByText('Sam')).toBeTruthy()
  })

  it('says when nobody matches, and when the search fails', async () => {
    await open(find)
    await type('zzz')
    expect(screen.getByText('No one by that name')).toBeTruthy()

    vi.mocked(searchPeople).mockRejectedValueOnce(new Error('offline'))
    await type('zzzz')
    expect(screen.getByText("Couldn't search")).toBeTruthy()
    expect(screen.getByText('offline')).toBeTruthy()
  })

  it("an older search's answer doesn't replace a newer one's", async () => {
    let answerOld: (people: ReturnType<typeof person>[]) => void = () => {}
    vi.mocked(searchPeople).mockReturnValueOnce(
      new Promise(resolve => {
        answerOld = resolve
      })
    )
    vi.mocked(searchPeople).mockResolvedValueOnce([person('Robin')])
    await open(find)
    await type('r')
    await type('ro')
    await act(async () => answerOld([person('Rita')]))
    expect(screen.getByText('Robin')).toBeTruthy()
    expect(screen.queryByText('Rita')).toBeNull()
  })

  it("says when suggestions don't load", async () => {
    vi.mocked(getSuggestedFriends).mockResolvedValue(undefined)
    await open(find)
    expect(screen.getByText("Couldn't load suggestions")).toBeTruthy()
  })

  it('opens your QR code', async () => {
    await open(find)
    fireEvent.click(screen.getByRole('button', { name: 'Show your QR code' }))
    expect(screen.getByText('Pump track')).toBeTruthy()
  })
})
