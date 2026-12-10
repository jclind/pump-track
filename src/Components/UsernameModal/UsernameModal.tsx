import React, { useEffect, useRef, useState } from 'react'
import Modal from 'react-modal'
import { useNavigate } from 'react-router-dom'
import styles from '../../_exports.module.scss'
import { USERNAME_FAILED, changeUsername } from '../../services/username'
import { cleanUsername, usernameProblem } from '../../util/username'
import './UsernameModal.scss'

const customStyles = {
  content: {
    top: '50%',
    left: '50%',
    right: 'auto',
    bottom: 'auto',
    marginRight: '-50%',
    transform: 'translate(-50%, -50%)',
    background: styles.primaryBackground,
    borderColor: styles.borderColor,
    borderRadius: '6px',
    padding: '20px',
    width: '340px',
    maxWidth: '88%',
    boxSizing: 'border-box' as const,
  },
  overlay: {
    zIndex: '1000',
    background: 'rgba(0, 0, 0, 0.5)',
  },
}

type UsernameModalProps = {
  isOpen: boolean
  onClose: () => void
  username: string
}

// Mounted when the dialog opens, so it starts fresh each time.
const UsernameForm = ({
  onClose,
  username,
  saving,
  setSaving,
}: Omit<UsernameModalProps, 'isOpen'> & {
  saving: boolean
  setSaving: (saving: boolean) => void
}) => {
  const navigate = useNavigate()
  const input = useRef<HTMLInputElement>(null)
  // False once you've left the page, which the Back button can do mid-save.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const [text, setText] = useState(username)
  // What went wrong with the last save, until the name changes.
  const [error, setError] = useState<string | null>(null)

  const name = cleanUsername(text)
  const problem = usernameProblem(name)
  // Your own name may be an old one that breaks today's limits. Leave it be.
  const unchanged = name === username
  const message = unchanged ? null : error ?? problem

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (unchanged) return onClose()
    if (problem) return
    setSaving(true)
    try {
      await changeUsername(name)
      if (!here.current) return
      onClose()
      navigate(`/user/${name}`, { replace: true })
    } catch (err) {
      setError((err as Error)?.message || USERNAME_FAILED)
      input.current?.focus()
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className='username-form' onSubmit={save}>
      <label htmlFor='new-username'>Username</label>
      <div className='field'>
        <span className='at' aria-hidden>
          @
        </span>
        <input
          ref={input}
          id='new-username'
          autoFocus
          autoComplete='off'
          autoCapitalize='none'
          autoCorrect='off'
          spellCheck={false}
          maxLength={60}
          value={text}
          onFocus={e => e.target.select()}
          onChange={e => {
            setText(e.target.value)
            setError(null)
          }}
          readOnly={saving}
          aria-invalid={!!message}
          aria-describedby='username-message'
        />
      </div>
      <div id='username-message' className='message' role='status'>
        {message}
      </div>
      <div className='buttons'>
        <button
          type='button'
          className='cancel'
          onClick={onClose}
          disabled={saving}
        >
          Cancel
        </button>
        <button
          type='submit'
          className='save'
          disabled={saving || unchanged || !!problem}
        >
          {saving ? 'Saving' : 'Save'}
        </button>
      </div>
    </form>
  )
}

const UsernameModal = ({ isOpen, onClose, username }: UsernameModalProps) => {
  const [saving, setSaving] = useState(false)
  // A save under way finishes before the dialog can close.
  const close = () => {
    if (!saving) onClose()
  }
  return (
    <Modal
      isOpen={isOpen}
      onRequestClose={close}
      style={customStyles}
      contentLabel='Change username'
    >
      <UsernameForm
        onClose={onClose}
        username={username}
        saving={saving}
        setSaving={setSaving}
      />
    </Modal>
  )
}

export default UsernameModal
