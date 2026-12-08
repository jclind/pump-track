// toast.error renders its argument, and React can't render an Error object.
export const errorMessage = (error: unknown): string => {
  const message = (error as { message?: unknown } | null)?.message
  if (typeof message === 'string' && message) return message
  if (typeof error === 'string' && error) return error
  return 'Something went wrong'
}

// Firebase Auth codes that mean the user stopped the sign-in themselves.
// Closing the Google popup, or opening a new one over it, isn't an error.
const SIGN_IN_CANCEL_CODES = new Set([
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/user-cancelled',
])

const SIGN_IN_MESSAGES: Record<string, string> = {
  'auth/popup-blocked': 'Allow pop-ups for this site to sign in',
  'auth/network-request-failed':
    "Couldn't reach Google. Check your connection and try again.",
  'auth/too-many-requests': 'Too many sign-in attempts. Wait a minute and try again.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/unauthorized-domain': "Sign-in isn't set up for this address.",
  'auth/operation-not-supported-in-this-environment':
    "This browser can't open the Google sign-in window.",
  'auth/internal-error': "Sign-in didn't work. Try again.",
}

// What to show when a sign-in fails, or null when there's nothing to show.
export const signInErrorMessage = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') {
    if (SIGN_IN_CANCEL_CODES.has(code)) return null
    if (SIGN_IN_MESSAGES[code]) return SIGN_IN_MESSAGES[code]
  }
  return errorMessage(error)
}
