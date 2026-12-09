import React, { useState, useEffect } from 'react'
import './FriendsList.scss'
import {
  acceptFriendRequestFrom,
  deleteFriendship,
  getSuggestedFriends,
  sendFriendRequestTo,
  statusWith,
  SuggestedFriendData,
  useFriendships,
} from '../../services/friends'
import toast from 'react-hot-toast'
import Avatar from '../Avatar/Avatar'
import Skeleton from '@mui/material/Skeleton'
import styles from '../../_exports.module.scss'
import { Link } from 'react-router-dom'

type SuggestedFriendProps = {
  friendData?: SuggestedFriendData | null
  loading?: boolean
}
const SuggestedFriend = ({
  friendData = null,
  loading = false,
}: SuggestedFriendProps) => {
  const [requested, setRequested] = useState(false)

  const { displayName, photoUrl, username, uid } = friendData ?? {}

  // The list itself loads once, so each card follows the listener.
  const friendships = useFriendships()
  const status = uid ? statusWith(friendships, uid) : 'not_friends'
  useEffect(() => {
    setRequested(status === 'outgoing')
  }, [status])

  const handleRequestFriend = (
    e: React.MouseEvent<HTMLButtonElement, MouseEvent>
  ) => {
    e.preventDefault()
    // By uid: looking a username up needs a connection.
    if (uid) {
      if (status === 'friends') {
        return
      } else if (status === 'incoming') {
        acceptFriendRequestFrom(uid).catch((err: any) => {
          toast.error(err?.message || String(err), {
            position: 'bottom-center',
          })
        })
      } else if (!requested) {
        setRequested(true)
        sendFriendRequestTo(uid).catch((err: any) => {
          toast.error(err?.message || String(err), {
            position: 'bottom-center',
          })
          setRequested(false)
        })
      } else {
        setRequested(false)
        deleteFriendship(uid).catch((err: any) => {
          toast.error(err?.message || String(err), {
            position: 'bottom-center',
          })
          setRequested(true)
        })
      }
    }
  }

  return (
    <Link
      className='suggested-friend'
      to={loading ? '#' : `../user/${username}`}
    >
      <div className='profile-picture-container'>
        {loading ? (
          <Skeleton
            sx={{ bgcolor: styles.tertiaryBackground }}
            variant='circular'
            width={40}
            height={40}
          />
        ) : (
          <Avatar
            photoUrl={photoUrl}
            displayName={displayName}
            username={username}
          />
        )}
      </div>
      {loading ? (
        <Skeleton
          sx={{ bgcolor: styles.tertiaryBackground }}
          variant='text'
          className='display-name'
        />
      ) : (
        <div className='display-name'>{displayName}</div>
      )}
      {loading ? (
        <Skeleton
          sx={{ bgcolor: styles.tertiaryBackground }}
          variant='text'
          className='request-btn'
        />
      ) : (
        <button
          className={`request-btn btn-no-styles ${
            requested || status === 'friends' ? 'requested' : ''
          }`}
          disabled={loading}
          onClick={handleRequestFriend}
        >
          {status === 'friends'
            ? 'Friends'
            : status === 'incoming'
            ? 'Accept'
            : requested
            ? 'Requested'
            : 'Add'}
        </button>
      )}
    </Link>
  )
}

const FriendsList = () => {
  const [suggestedFriendList, setSuggestedFriendList] = useState<
    SuggestedFriendData[]
  >([])
  const [suggestedLoading, setSuggestedLoading] = useState(true)
  const [isSuggestedData, setIsSuggestedData] = useState(true)

  useEffect(() => {
    setSuggestedLoading(true)
    getSuggestedFriends()
      .then(res => {
        if (res) {
          setSuggestedFriendList(res || [])
        } else {
          setIsSuggestedData(false)
        }
        setSuggestedLoading(false)
      })
      .catch(() => {
        setSuggestedLoading(false)
      })
  }, [])

  return (
    <div className='friends-container'>
      <div className='suggested-friends-container'>
        <div className='account-header'>Suggested Friends</div>
        <div className='suggested-friends-list'>
          {isSuggestedData ? (
            suggestedLoading ? (
              <>
                <SuggestedFriend loading={true} />
                <SuggestedFriend loading={true} />
                <SuggestedFriend loading={true} />
              </>
            ) : (
              suggestedFriendList.map(friend => {
                return (
                  <React.Fragment key={friend.username}>
                    <SuggestedFriend friendData={friend} />
                  </React.Fragment>
                )
              })
            )
          ) : (
            <h5>No Suggested Friends Right Now</h5>
          )}
        </div>
      </div>
    </div>
  )
}

export default FriendsList
