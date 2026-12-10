import React from 'react'
import './FriendsList.scss'
import { useFriendList } from '../../../services/friends'
import UserCard from '../UserCard/UserCard'
import NoDataAnimation from '../../NoDataAnimation/NoDataAnimation'

type FriendsListProps = {
  setNumFriends: React.Dispatch<React.SetStateAction<number | null>>
}

// The list comes live from the friendships listener, so a removed friend
// leaves it on its own and there is no page to load more of.
const FriendsList = ({ setNumFriends }: FriendsListProps) => {
  const { list: friends, loading, error } = useFriendList('friends')
  const noop = () => {}

  return (
    <div className='friends-list-page'>
      <div className='friends-list'>
        {error && !friends ? (
          <div className='friends-no-data'>
            <div className='no-data-title'>Couldn't load friends</div>
            <p>{error}</p>
          </div>
        ) : !loading && friends && friends.length <= 0 ? (
          <div className='friends-no-data'>
            <NoDataAnimation />

            <div className='no-data-title'>No Current Friends</div>
            <p>
              All of your future friends will show up here. Make sure to check
              back later.
            </p>
          </div>
        ) : friends && !loading ? (
          friends.map(user => {
            return (
              <UserCard
                key={user.friendUID}
                user={user}
                type='friend'
                removeFromList={noop}
                setNumFriends={setNumFriends}
              />
            )
          })
        ) : (
          <>
            <UserCard user={null} type='friend' loading={true} />
            <UserCard user={null} type='friend' loading={true} />
            <UserCard user={null} type='friend' loading={true} />
          </>
        )}
      </div>
    </div>
  )
}

export default FriendsList
