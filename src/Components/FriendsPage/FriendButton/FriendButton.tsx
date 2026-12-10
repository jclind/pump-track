import React from 'react'
import './FriendButton.scss'
import FriendMenu from '../FriendMenu/FriendMenu'
import {
  acceptFriendRequestFrom,
  deleteFriendship,
  sendFriendRequestTo,
} from '../../../services/friends'
import { friendTap } from '../../../util/friendTap'
import { FriendsStatusType } from '../../../types'

type ButtonProps = { uid: string }

export const AcceptButton = ({ uid }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn primary'
    onClick={() => friendTap(() => acceptFriendRequestFrom(uid))}
  >
    Accept
  </button>
)

export const DeclineButton = ({ uid }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn quiet'
    onClick={() => friendTap(() => deleteFriendship(uid))}
  >
    Decline
  </button>
)

export const CancelButton = ({ uid }: ButtonProps) => (
  <button
    type='button'
    className='friend-btn quiet'
    onClick={() => friendTap(() => deleteFriendship(uid))}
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
        <AcceptButton uid={uid} />
        <DeclineButton uid={uid} />
      </div>
    ) : (
      <AcceptButton uid={uid} />
    )
  }
  if (status === 'not_friends') {
    return (
      <button
        type='button'
        className={`friend-btn ${onProfile ? 'primary' : 'soft'}`}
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
