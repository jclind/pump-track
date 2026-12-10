import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../services/firestore', () => ({
  db: {},
  auth: { currentUser: { uid: 'u1' } },
}))
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  getDocFromServer: vi.fn(),
  waitForPendingWrites: () => Promise.resolve(),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }))

import { resetSync, saveWrites } from '../../services/sync'
import SyncStatus from './SyncStatus'

const setOnline = (online: boolean) =>
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })

beforeEach(() => {
  resetSync()
  setOnline(true)
})

// A save that the server refuses after the caller moved on.
const lateFailure = async () => {
  setOnline(false)
  let reject!: (e: unknown) => void
  const pending = new Promise<void>((_, rej) => {
    reject = rej
  })
  await act(() => saveWrites([{ start: () => pending }], { label: 'Edit' }))
  setOnline(true)
  await act(async () => {
    reject(new Error('nope'))
    await new Promise(r => setTimeout(r, 0))
  })
}

it('the failed chip has Retry and a named Dismiss button that clears it', async () => {
  render(<SyncStatus uid='u1' />)
  await lateFailure()
  expect(screen.getByText("Edit didn't save")).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText("Edit didn't save")).not.toBeInTheDocument()
})

it('signing out clears the failed chip', async () => {
  const { unmount } = render(<SyncStatus uid='u1' />)
  await lateFailure()
  unmount()
  render(<SyncStatus uid='u1' />)
  expect(screen.queryByText("Edit didn't save")).not.toBeInTheDocument()
})
