import React from 'react'
import './IncomingRequests.scss'
import { useFriendList } from '../../../services/friends'
import UserCard from '../UserCard/UserCard'
import NoDataAnimation from '../../NoDataAnimation/NoDataAnimation'
import { useFriendsContext } from '../../../Pages/Friends/Friends'

// Live from the friendships listener: an accepted or declined request
// leaves the list as soon as the write is made.
const IncomingFriendRequests = () => {
  const { list: incomingList, loading, error } = useFriendList('incoming')
  const { setNumIncoming, setNumFriends } = useFriendsContext()
  const noop = () => {}

  return (
    <div className='incoming-requests-page'>
      {error && !incomingList ? (
        <div className='friends-no-data'>
          <div className='no-data-title'>Couldn't load requests</div>
          <p>{error}</p>
        </div>
      ) : !loading && incomingList && incomingList.length <= 0 ? (
        <div className='friends-no-data'>
          <NoDataAnimation />

          <div className='no-data-title'>No Friend Requests</div>
          <p>
            All future friend requests will show up here so make sure to check
            back in the future.
          </p>
        </div>
      ) : (
        <div className='friends-list'>
          {loading && (
            <>
              <UserCard user={null} type='incoming' loading={true} />
              <UserCard user={null} type='incoming' loading={true} />
              <UserCard user={null} type='incoming' loading={true} />
            </>
          )}
          {!loading &&
            incomingList &&
            incomingList.map(user => {
              return (
                <UserCard
                  key={user.friendUID}
                  user={user}
                  type='incoming'
                  removeFromList={noop}
                  setNumIncoming={setNumIncoming}
                  setNumFriends={setNumFriends}
                />
              )
            })}
        </div>
      )}
    </div>
  )
}

export default IncomingFriendRequests
