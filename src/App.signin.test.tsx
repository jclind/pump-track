import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, vi } from 'vitest'
import toast from 'react-hot-toast'
import App from './App'
import { auth } from './services/firestore'
import { signupWithGoogle } from './services/auth'

type FakeUser = { uid: string } | null
let authListener: (user: FakeUser) => void = () => {}

vi.mock('./services/firestore', () => ({
  emulatorsOn: false,
  auth: {
    currentUser: null,
    onAuthStateChanged: (cb: (user: { uid: string } | null) => void) => {
      authListener = cb
      return () => {}
    },
  },
}))
vi.mock('./services/auth', () => ({
  getUsername: vi.fn(async () => 'sam'),
  signupWithGoogle: vi.fn(async () => {}),
  updateUserActivity: vi.fn(),
}))
vi.mock('./Pages/Home', () => ({ default: () => <div>home</div> }))
vi.mock('./Components/Layout/Layout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

// One pending popup per click. The test settles each the way Firebase would.
type Popup = {
  succeed: () => void
  fail: (error?: unknown) => void
}
let popups: Popup[] = []

const authError = (code: string) =>
  Object.assign(new Error(`Firebase: Error (${code}).`), { code })

beforeEach(() => {
  vi.useFakeTimers()
  popups = []
  // Like the real signupWithGoogle: cancels are swallowed there, the
  // credential callback runs before the profile work, and it never rejects
  // for a closed popup.
  vi.mocked(signupWithGoogle).mockImplementation(
    (_account, onCredential) =>
      new Promise<void>(resolve => {
        popups.push({
          succeed: () => {
            onCredential?.()
            resolve()
          },
          fail: () => resolve(),
        })
      })
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  ;(auth as { currentUser: unknown }).currentUser = null
})

const renderSignedOut = () => {
  const view = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  )
  act(() => authListener(null))
  // Let the overlay's hide delay run
  act(() => vi.advanceTimersByTime(200))
  return view
}
const signInButton = () =>
  screen.getByRole('button', { name: /Sign In With Google/ })
const overlay = (container: HTMLElement) =>
  container.querySelector('.loading-overlay')!
const isWaiting = () => signInButton().getAttribute('aria-busy') === 'true'

test('the button shows it is waiting and stays clickable while the popup is open', () => {
  const { container } = renderSignedOut()
  fireEvent.click(signInButton())

  expect(isWaiting()).toBe(true)
  expect(signInButton()).not.toBeDisabled()
  expect(screen.getByText('Waiting for Google…')).not.toHaveClass(
    'label-hidden'
  )
  expect(overlay(container)).toHaveClass('hidden')
})

test('closing the popup shows no toast and frees the button', async () => {
  const toastError = vi.spyOn(toast, 'error')
  const { container } = renderSignedOut()
  fireEvent.click(signInButton())

  await act(async () => popups[0].fail(authError('auth/popup-closed-by-user')))
  expect(isWaiting()).toBe(false)
  expect(overlay(container)).toHaveClass('hidden')
  expect(toastError).not.toHaveBeenCalled()
})

test('getting focus back frees the button in about half a second', () => {
  renderSignedOut()
  fireEvent.click(signInButton())

  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  act(() => vi.advanceTimersByTime(400))
  expect(isWaiting()).toBe(true)
  act(() => vi.advanceTimersByTime(100))
  expect(isWaiting()).toBe(false)
})

test('a second click cancels the first popup silently', async () => {
  const toastError = vi.spyOn(toast, 'error')
  renderSignedOut()
  fireEvent.click(signInButton())
  fireEvent.click(signInButton())
  expect(signupWithGoogle).toHaveBeenCalledTimes(2)

  // Firebase rejects the first popup when the second one opens
  await act(async () =>
    popups[0].fail(authError('auth/cancelled-popup-request'))
  )
  expect(toastError).not.toHaveBeenCalled()
  // The first popup's end doesn't free the button the second one holds
  expect(isWaiting()).toBe(true)
})

test('a late success after a focus reset still signs in', async () => {
  renderSignedOut()
  fireEvent.click(signInButton())
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
  act(() => vi.advanceTimersByTime(500))
  expect(isWaiting()).toBe(false)

  // Google answers after the button reset
  const user = { uid: 'u1' }
  ;(auth as { currentUser: unknown }).currentUser = user
  await act(async () => popups[0].succeed())
  await act(async () => authListener(user))
  expect(screen.getByText('home')).toBeTruthy()
})

test('the overlay shows only after Google returns a user', () => {
  const { container } = renderSignedOut()
  vi.mocked(signupWithGoogle).mockImplementationOnce(
    (_account, onCredential) =>
      new Promise<void>(() => {
        // Credential back, profile work still running
        onCredential?.()
      })
  )
  fireEvent.click(signInButton())
  expect(overlay(container)).toHaveClass('visible')
  expect(signInButton()).toBeDisabled()
})

test('a slow sign-up after Google returns still hits the loading timeout', () => {
  const toastError = vi.spyOn(toast, 'error')
  const { container } = renderSignedOut()
  vi.mocked(signupWithGoogle).mockImplementationOnce(
    (_account, onCredential) =>
      new Promise<void>(() => {
        onCredential?.()
      })
  )
  fireEvent.click(signInButton())
  act(() => vi.advanceTimersByTime(10000))
  expect(overlay(container)).toHaveClass('hidden')
  expect(toastError).toHaveBeenCalledWith(
    'Loading is taking too long. Try refreshing.',
    expect.anything()
  )
})

test('a rejected sign-in shows the plain message for a blocked popup', async () => {
  const toastError = vi.spyOn(toast, 'error')
  renderSignedOut()
  vi.mocked(signupWithGoogle).mockRejectedValueOnce(
    authError('auth/popup-blocked')
  )
  await act(async () => {
    fireEvent.click(signInButton())
  })
  expect(toastError).toHaveBeenCalledWith(
    'Allow pop-ups for this site to sign in',
    expect.anything()
  )
})
