import React from 'react'
import './OutgoingRequests.scss'
import UserCard from '../UserCard/UserCard'
import { useFriendList } from '../../../services/friends'
import NoDataAnimation from '../../NoDataAnimation/NoDataAnimation'

const OutgoingRequests = () => {
  const { list: outgoingList, loading, error } = useFriendList('outgoing')
  return (
    <div className='outgoing-requests-page'>
      <div className='friends-list'>
        {error && !outgoingList ? (
          <div className='friends-no-data'>
            <div className='no-data-title'>Couldn't load requests</div>
            <p>{error}</p>
          </div>
        ) : !loading && outgoingList && outgoingList.length <= 0 ? (
          <div className='friends-no-data'>
            <NoDataAnimation />

            <div className='no-data-title'>No Outgoing Requests</div>
            <p>
              All pending friend requests will show up here, check back when
              you've sent a request.
            </p>
          </div>
        ) : !loading && outgoingList ? (
          outgoingList.map(user => {
            return (
              <UserCard key={user.friendUID} user={user} type={'outgoing'} />
            )
          })
        ) : (
          <>
            <UserCard user={null} type='outgoing' loading={true} />
            <UserCard user={null} type='outgoing' loading={true} />
            <UserCard user={null} type='outgoing' loading={true} />
          </>
        )}
      </div>
    </div>
  )
}

export default OutgoingRequests
