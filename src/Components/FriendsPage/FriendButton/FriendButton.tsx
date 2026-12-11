import React from 'react'
import './FriendButton.scss'
import FriendMenu from '../FriendMenu/FriendMenu'
import {
  acceptFriendRequestFrom,
  cancelFriendRequest,
  deleteFriendship,
  sendFriendRequestTo,
} from '../../../services/friends'
import { friendTap } from '../../../util/friendTap'
import { FriendsStatusType } from '../../../types'

// The name is for screen readers, so a list of these doesn't read alike.
type ButtonProps = { uid: string; name: string }

export const AcceptButton = ({ uid, name }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn primary'
    aria-label={`Accept ${name}`}
    onClick={() => friendTap(() => acceptFriendRequestFrom(uid))}
  >
    Accept
  </button>
)

export const DeclineButton = ({ uid, name }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn quiet'
    aria-label={`Decline ${name}`}
    onClick={() => friendTap(() => deleteFriendship(uid))}
  >
    Decline
  </button>
)

export const CancelButton = ({ uid, name }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn quiet'
    aria-label={`Cancel request to ${name}`}
    onClick={() => friendTap(() => cancelFriendRequest(uid))}
  >
    Cancel
  </button>
)

type FriendButtonProps = {
  uid: string
  name: string
  // Live from the friendships listener, so the button holds no state.
  status: FriendsStatusType
  // On a profile it's the page's main action, so Add is solid and a request
  // can be declined too.
  onProfile?: boolean
}

const FriendButton = ({ uid, name, status, onProfile }: FriendButtonProps) => {
  if (status === 'incoming') {
    return onProfile ? (
      <div className='friend-btn-pair'>
        <AcceptButton uid={uid} name={name} />
        <DeclineButton uid={uid} name={name} />
      </div>
    ) : (
      <AcceptButton uid={uid} name={name} />
    )
  }
  if (status === 'not_friends') {
    return (
      <button
        type='button'
        className={`friend-btn ${onProfile ? 'primary' : 'soft'}`}
        aria-label={onProfile ? undefined : `Add ${name}`}
        onClick={() => friendTap(() => sendFriendRequestTo(uid))}
      >
        {onProfile ? 'Add friend' : 'Add'}
      </button>
    )
  }
  // Keyed, so a menu left open doesn't carry over to the new status.
  return (
    <FriendMenu
      key={status}
      uid={uid}
      name={name}
      status={status}
      trigger='button'
    />
  )
}

export default FriendButton
