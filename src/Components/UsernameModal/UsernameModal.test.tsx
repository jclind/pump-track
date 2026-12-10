import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import Modal from 'react-modal'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import UsernameModal from './UsernameModal'
import { changeUsername } from '../../services/username'

vi.mock('../../services/username', () => ({
  USERNAME_FAILED: "Couldn't save that. Try again.",
  changeUsername: vi.fn(),
}))
Modal.setAppElement(document.createElement('div'))

const Where = () => <div data-testid='at'>{useLocation().pathname}</div>
const onClose = vi.fn()
const open = (username = 'sam') =>
  render(
    <MemoryRouter initialEntries={[`/user/${username}`]}>
      <UsernameModal isOpen onClose={onClose} username={username} />
      <Where />
    </MemoryRouter>
  )
const input = () => screen.getByLabelText<HTMLInputElement>('Username')
const type = (value: string) => fireEvent.change(input(), { target: { value } })
const saveButton = () => screen.getByRole('button', { name: /^Sav/ })
const submit = () => act(async () => void fireEvent.submit(input().form!))

beforeEach(() => {
  vi.mocked(changeUsername).mockReset().mockResolvedValue()
  onClose.mockReset()
})

describe('UsernameModal', () => {
  it('saves, closes, and goes to the new address', async () => {
    open()
    type(' @LiftKing ')
    await submit()
    expect(changeUsername).toHaveBeenCalledWith('liftking')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('at')).toHaveTextContent('/user/liftking')
  })

  it('starts at your username with nothing to save', async () => {
    open()
    expect(input().value).toBe('sam')
    expect(saveButton()).toBeDisabled()
    await submit()
    expect(changeUsername).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it("says why a name won't do, and doesn't send it", async () => {
    open()
    type('a')
    expect(screen.getByRole('status')).toHaveTextContent('At least 3 characters')
    expect(saveButton()).toBeDisabled()
    await submit()
    expect(changeUsername).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("doesn't complain about a name you have from before the limits", () => {
    const long = 'x'.repeat(57)
    open(long)
    expect(input().value).toBe(long)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('stays open with the reason when the save fails, until you type', async () => {
    vi.mocked(changeUsername).mockRejectedValueOnce(new Error('Taken'))
    open()
    type('kim')
    await submit()
    expect(screen.getByRole('status')).toHaveTextContent('Taken')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('at')).toHaveTextContent('/user/sam')
    type('kim2')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(saveButton()).toBeEnabled()
  })

  it("doesn't pull you back if you leave while it saves", async () => {
    let done = () => {}
    vi.mocked(changeUsername).mockReturnValueOnce(
      new Promise(resolve => (done = resolve))
    )
    const Profile = () => (
      <>
        <UsernameModal isOpen onClose={onClose} username='sam' />
        <Link to='/'>leave</Link>
      </>
    )
    render(
      <MemoryRouter initialEntries={['/user/sam']}>
        <Where />
        <Routes>
          <Route path='/user/:username' element={<Profile />} />
          <Route path='/' element={null} />
        </Routes>
      </MemoryRouter>
    )
    type('liftking')
    await submit()
    fireEvent.click(screen.getByText('leave'))
    await act(async () => done())
    expect(screen.getByTestId('at')).toHaveTextContent(/^\/$/)
  })

  it("can't be sent twice or closed while saving", async () => {
    let done = () => {}
    vi.mocked(changeUsername).mockReturnValueOnce(
      new Promise(resolve => (done = resolve))
    )
    open()
    type('liftking')
    await submit()
    expect(saveButton()).toHaveTextContent('Saving')
    await submit()
    expect(changeUsername).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    fireEvent.keyDown(input(), { key: 'Escape', keyCode: 27 })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => done())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
