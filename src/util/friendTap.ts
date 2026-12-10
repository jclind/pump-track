import toast from 'react-hot-toast'

// Friend buttons change under the finger: Add turns into Requested, and the
// next request slides up to where Accept was. A second tap this soon after a
// change is the tail of a double tap, so it does nothing.
const DOUBLE_TAP_MS = 500
let lastTap = 0

export const justTapped = () => Date.now() - lastTap < DOUBLE_TAP_MS
export const markTap = () => {
  lastTap = Date.now()
}
export const resetTaps = () => {
  lastTap = 0
}

// Runs a friend write. The lists and buttons follow the friendships listener,
// which shows a write at once and takes it back if it's refused, so the only
// thing left to do on a failure is say so.
export const friendTap = (write: () => Promise<unknown>) => {
  if (justTapped()) return
  markTap()
  write().catch(error => {
    const message = (error as { message?: string } | null)?.message
    toast.error(message || String(error), { position: 'bottom-center' })
  })
}
