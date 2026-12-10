import { useEffect, useState } from 'react'
import {
  checkJournal,
  dismissFailed,
  retryFailed,
  setSyncUser,
  useSyncStatus,
} from '../../services/sync'
import './SyncStatus.scss'

// Most saves finish well inside this, so a quick save shows nothing.
const SAVING_DELAY_MS = 1000

// One quiet chip for the sync state. It's fixed in place, so it never moves
// the page when it appears. "saved" shows nothing.
const SyncStatus = ({ uid }: { uid: string }) => {
  const { state, label, message } = useSyncStatus()
  const [showSaving, setShowSaving] = useState(false)

  // Runs once per user. checkJournal itself ignores a second call, so
  // StrictMode's double effect does no harm.
  useEffect(() => {
    checkJournal(uid)
  }, [uid])

  // A user switch or sign-out drops the last user's failed write.
  useEffect(() => {
    setSyncUser(uid)
    return () => setSyncUser(null)
  }, [uid])

  useEffect(() => {
    if (state !== 'saving') {
      setShowSaving(false)
      return
    }
    const timer = setTimeout(() => setShowSaving(true), SAVING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [state])

  let content = null
  if (state === 'offline') {
    content = <span>Offline. Changes save when you're back.</span>
  } else if (state === 'saving' && showSaving) {
    content = <span>Saving…</span>
  } else if (state === 'failed') {
    content = (
      <>
        <span title={message ?? undefined}>{label} didn't save</span>
        <button type='button' onClick={retryFailed}>
          Retry
        </button>
        <button
          type='button'
          className='sync-status-dismiss'
          aria-label='Dismiss'
          onClick={dismissFailed}
        >
          ×
        </button>
      </>
    )
  }

  return (
    <div className='sync-status' role='status' aria-live='polite'>
      {content && (
        <div className={`sync-status-chip sync-status-${state}`}>
          <span className='sync-status-dot' aria-hidden='true' />
          {content}
        </div>
      )}
    </div>
  )
}

export default SyncStatus
