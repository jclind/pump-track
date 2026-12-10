import React, { useState, useEffect } from 'react'
import './Account.scss'
import UserDetails from '../../Components/UserDetails/UserDetails'
import { useParams } from 'react-router-dom'
import { getUserData, getUsername, watchOwnProfile } from '../../services/auth'
import { FriendsStatusType, UserProfileDataType } from '../../types'
import FriendsList from '../../Components/FriendsList/FriendsList'
import {
  getNumberOfFriends,
  useFriendships,
  useFriendshipStatus,
} from '../../services/friends'
import FriendStatusButton from '../../Components/FriendStatusButton/FriendStatusButton'
import LastWorkout from '../../Components/LastWorkout/LastWorkout'
import NotFound from '../../Components/NotFound/NotFound'

const AccountPage = () => {
  const [userData, setUserData] = useState<UserProfileDataType | null>(null)
  const [ownProfile, setOwnProfile] = useState<UserProfileDataType | null>(null)
  const [numFriends, setNumFriends] = useState<number | null>(null)
  const [currUserIsAuthor, setCurrUserIsAuthor] = useState<boolean | null>(null)
  const [friendshipStatus, setFriendshipStatus] =
    useState<FriendsStatusType | null>(null)
  const [userDetailsLoading, setUserDetailsLoading] = useState(true)
  const [userNotFound, setUserNotFound] = useState(false)
  const { username } = useParams()

  const checkCurrUserIsAuthor = async (username: string) => {
    const currUsername = await getUsername()
    setCurrUserIsAuthor(currUsername === username)
  }

  const getUserDetails = async (username: string) => {
    const p1 = getUserData(username).then(res => {
      if (res === undefined) return
      setUserData(res)
      setUserNotFound(!res)
    })
    const p2 = getNumberOfFriends(username).then(res => {
      setNumFriends(res || 0)
    })
    const p3 = checkCurrUserIsAuthor(username)
    await Promise.all([p1, p2, p3])
  }
  useEffect(() => {
    if (username) {
      getUserDetails(username).then(() => setUserDetailsLoading(false))
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username])

  // A page opened with no signal fills in once it's back.
  useEffect(() => {
    if (!username || userData) return
    const onOnline = () => {
      getUserDetails(username)
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, userData])

  // Your own profile stays live, so the workout count catches up with a save
  // while the page is open.
  useEffect(() => {
    if (!currUserIsAuthor) return
    return watchOwnProfile(setOwnProfile)
  }, [currUserIsAuthor])

  // Live, so the button follows what the other person does. The button also
  // sets the status itself on a click, ahead of the write.
  const liveStatus = useFriendshipStatus(
    currUserIsAuthor === false && username && !userNotFound ? username : null
  )
  useEffect(() => {
    setFriendshipStatus(liveStatus)
  }, [liveStatus])
  const friendships = useFriendships()

  if (!username) return null

  if (userNotFound) {
    return (
      <div className='account-page'>
        <NotFound
          title='User not found'
          message={`No one here goes by @${username}.`}
        />
      </div>
    )
  }

  return (
    <div className='account-page'>
      <UserDetails
        userData={ownProfile ?? userData}
        loading={userDetailsLoading}
        numFriends={
          currUserIsAuthor && friendships.ready
            ? friendships.friends.length
            : numFriends
        }
        currUserIsAuthor={currUserIsAuthor}
      />
      {currUserIsAuthor && <LastWorkout />}
      {currUserIsAuthor === false &&
        friendshipStatus &&
        friendshipStatus !== 'friends' && (
          <FriendStatusButton
            friendshipStatus={friendshipStatus}
            setFriendshipStatus={setFriendshipStatus}
            accountUsername={username}
          />
        )}

      {currUserIsAuthor && <FriendsList />}
    </div>
  )
}

// Keyed by username, so one person's profile never shows at another's address
// while theirs loads, or when it can't load offline.
const Account = () => {
  const { username } = useParams()
  return <AccountPage key={username} />
}

export default Account
