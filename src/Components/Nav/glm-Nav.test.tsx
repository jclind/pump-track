import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import Nav from './Nav'
import { logout } from '../../services/auth'

vi.mock('../../services/auth', () => ({
  logout: vi.fn(async () => {}),
}))

const h = vi.hoisted(() => ({ incoming: [] as unknown[], username: 'sam' }))
vi.mock('../../services/username', () => ({
  useOwnUsername: () => h.username,
}))
vi.mock('../../services/friends', () => ({
  useFriendships: () => ({ incoming: h.incoming }),
}))

const LocationProbe = () => {
  const location = useLocation()
  return <div data-testid='location'>at:{location.pathname}</div>
}

// The page buttons are icon-only, so they are addressed by class
const click = (el: Element | null) => {
  if (!el) throw new Error('button not found')
  fireEvent.click(el)
}
const renderNav = async (path = '/') => {
  const result = render(
    <MemoryRouter initialEntries={[path]}>
      <Nav />
      <LocationProbe />
      <Routes>
        <Route path='*' element={<div>page</div>} />
      </Routes>
    </MemoryRouter>
  )
  // let the username load before interacting
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  return result
}

describe('Nav', () => {
  it('renders the three page buttons and logout', async () => {
    const { container } = await renderNav()
    expect(container.querySelector('.home-btn')).toBeTruthy()
    expect(container.querySelector('.account-btn')).toBeTruthy()
    expect(container.querySelector('.exercise-charts-btn')).toBeTruthy()
    expect(screen.getByRole('button', { name: /logout/i })).toBeTruthy()
  })

  it('navigates to the charts page', async () => {
    const { container } = await renderNav()
    click(container.querySelector('.exercise-charts-btn'))
    expect(screen.getByTestId('location')).toHaveTextContent(/^at:\/charts$/)
  })

  it('navigates to the signed-in user page', async () => {
    const { container } = await renderNav()
    click(container.querySelector('.account-btn'))

    expect(screen.getByTestId('location')).toHaveTextContent(/^at:\/user\/sam$/)
  })

  it("doesn't go to /user/ before the username loads", async () => {
    h.username = ''
    const { container } = await renderNav()
    h.username = 'sam'
    click(container.querySelector('.account-btn'))

    expect(screen.getByTestId('location')).toHaveTextContent(/^at:\/$/)
  })

  it.each([
    ['/user/sam', true],
    ['/user/sam/friends', true],
    ['/user/sam/friends/incoming', true],
    ['/user/samantha', false],
    ['/user/alex', false],
    ['/charts', false],
  ])('marks the account tab active at %s: %s', async (path, active) => {
    const { container } = await renderNav(path)
    const btn = container.querySelector('.account-btn')
    expect(btn?.classList.contains('active')).toBe(active)
  })

  it("someone called charts doesn't light up the charts tab", async () => {
    const { container } = await renderNav('/user/charts')
    const charts = container.querySelector('.exercise-charts-btn')
    expect(charts?.classList.contains('active')).toBe(false)
  })

  it('names the icon-only buttons for screen readers', async () => {
    await renderNav()
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Your profile' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Charts' })).toBeTruthy()
  })

  it('marks the profile button while a friend request waits', async () => {
    const { container, unmount } = await renderNav()
    expect(container.querySelector('.request-dot')).toBeNull()
    unmount()

    h.incoming = [{}]
    const waiting = await renderNav()
    expect(waiting.container.querySelector('.request-dot')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /friend request waiting/ })
    ).toBeTruthy()
    h.incoming = []
  })

  it('logs out back to the home page', async () => {
    const { container } = await renderNav()
    click(container.querySelector('.account-btn'))

    expect(screen.getByTestId('location')).toHaveTextContent(/^at:\/user\/sam$/)

    fireEvent.click(screen.getByRole('button', { name: /logout/i }))
    // Exact match: 'at:/user/sam' also contains 'at:/'.
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^at:\/$/)
    )
    expect(logout).toHaveBeenCalledTimes(1)
  })
})
