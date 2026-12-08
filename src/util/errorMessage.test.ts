import { errorMessage, signInErrorMessage } from './errorMessage'

test('returns the message of an Error', () => {
  expect(errorMessage(new Error('Quota exceeded'))).toBe('Quota exceeded')
})

test('returns a string error as is', () => {
  expect(errorMessage('offline')).toBe('offline')
})

test('falls back to a fixed string for anything else', () => {
  expect(errorMessage(undefined)).toBe('Something went wrong')
  expect(errorMessage(null)).toBe('Something went wrong')
  expect(errorMessage({ code: 'x' })).toBe('Something went wrong')
  expect(errorMessage(new Error(''))).toBe('Something went wrong')
})

describe('signInErrorMessage', () => {
  const authError = (code: string) =>
    Object.assign(new Error(`Firebase: Error (${code}).`), { code })

  test('shows nothing when the user closed or replaced the popup', () => {
    expect(signInErrorMessage(authError('auth/popup-closed-by-user'))).toBeNull()
    expect(
      signInErrorMessage(authError('auth/cancelled-popup-request'))
    ).toBeNull()
    expect(signInErrorMessage(authError('auth/user-cancelled'))).toBeNull()
  })

  test('turns a blocked popup into a plain instruction', () => {
    expect(signInErrorMessage(authError('auth/popup-blocked'))).toBe(
      'Allow pop-ups for this site to sign in'
    )
  })

  test('falls back to the message for any other error', () => {
    expect(signInErrorMessage(new Error('username is taken'))).toBe(
      'username is taken'
    )
    expect(signInErrorMessage(undefined)).toBe('Something went wrong')
  })
})
