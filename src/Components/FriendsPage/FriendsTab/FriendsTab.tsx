import React from 'react'
import { Link } from 'react-router-dom'
import FriendMenu from '../FriendMenu/FriendMenu'
import PersonRow, { LoadingRows, PeopleMessage } from '../PersonRow/PersonRow'
import { useFriendList } from '../../../services/friends'
import { personName, toPerson, workoutCount } from '../../../util/person'

// Live from the friendships listener, so a removed friend leaves at once.
const FriendsTab = () => {
  const { list, loading, error } = useFriendList('friends')

  if (error && !list) {
    return (
      <PeopleMessage>
        Couldn't load friends
        <p>{error}</p>
      </PeopleMessage>
    )
  }
  if (loading || !list) return <LoadingRows />
  if (!list.length) {
    return (
      <PeopleMessage>
        No friends yet
        <Link className='friend-btn primary' to='find'>
          Find people
        </Link>
      </PeopleMessage>
    )
  }
  return (
    <div className='people'>
      {list.map(friend => (
        <PersonRow
          key={friend.friendUID}
          person={toPerson(friend)}
          detail={workoutCount(friend.totalWorkouts)}
        >
          <FriendMenu
            uid={friend.friendUID}
            name={personName(friend)}
            status='friends'
            trigger='dots'
          />
        </PersonRow>
      ))}
    </div>
  )
}

export default FriendsTab
