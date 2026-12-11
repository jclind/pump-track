import React, { useEffect, useRef, useState } from 'react'
import './FriendMenu.scss'
import { AiOutlineEllipsis } from 'react-icons/ai'
import { cancelFriendRequest, deleteFriendship } from '../../../services/friends'
import { friendTap, justTapped, markTap } from '../../../util/friendTap'

// Room the menu needs below its button: two 44px items, plus the edges.
const MENU_SPACE = 112

type FriendMenuProps = {
  uid: string
  name: string
  status: 'friends' | 'outgoing'
  // A row's dots, or a button that says the status.
  trigger: 'dots' | 'button'
}

const FriendMenu = ({ uid, name, status, trigger }: FriendMenuProps) => {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // Opens upward when there's no room below.
  const [up, setUp] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const label = status === 'friends' ? 'Friends' : 'Requested'

  const toggle = () => {
    if (justTapped()) return
    const button = buttonRef.current
    if (!open && button) {
      // .App hides what runs past its end, which can be above the fold.
      const app = button.closest('.App')?.getBoundingClientRect().bottom
      const end = Math.min(window.innerHeight, app ?? window.innerHeight)
      setUp(button.getBoundingClientRect().bottom + MENU_SPACE > end)
    }
    setConfirming(false)
    setOpen(!open)
  }
  // Back to the button, so a keyboard doesn't lose its place.
  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }
  // Tabbing out closes it. Safari doesn't focus a clicked button, so a blur to
  // nowhere isn't one.
  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget
    if (next && !wrapperRef.current?.contains(next)) setOpen(false)
  }
  const ask = () => {
    // So a double tap on Remove friend can't land on Remove.
    markTap()
    setConfirming(true)
  }
  const end = () => {
    if (justTapped()) return
    setOpen(false)
    friendTap(() =>
      status === 'outgoing' ? cancelFriendRequest(uid) : deleteFriendship(uid)
    )
  }

  return (
    <div className='friend-menu' ref={wrapperRef} onBlur={onBlur}>
      {trigger === 'dots' ? (
        <button
          type='button'
          ref={buttonRef}
          className='dots'
          aria-label={`More for ${name}`}
          aria-expanded={open}
          onClick={toggle}
        >
          <AiOutlineEllipsis className='icon' aria-hidden />
        </button>
      ) : (
        <button
          type='button'
          ref={buttonRef}
          className='friend-btn quiet'
          aria-label={`${label}, ${name}`}
          aria-expanded={open}
          onClick={toggle}
        >
          {label}
          <svg className='caret' viewBox='0 0 10 6' aria-hidden='true'>
            <path d='M1 1l4 4 4-4' />
          </svg>
        </button>
      )}
      {open && (
        <div className={`friend-menu-items ${up ? 'up' : ''}`}>
          {status === 'outgoing' ? (
            <button type='button' onClick={end}>
              Cancel request
            </button>
          ) : confirming ? (
            <>
              {/* Keep sits where Remove friend was, and keeps its focus. */}
              <button type='button' onClick={close}>
                Keep
              </button>
              <button type='button' className='danger' onClick={end}>
                Remove {name.split(' ')[0]}
              </button>
            </>
          ) : (
            <button type='button' className='danger' onClick={ask}>
              Remove friend
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export default FriendMenu
