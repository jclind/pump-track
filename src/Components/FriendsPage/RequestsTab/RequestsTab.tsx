import React from 'react'
import './RequestsTab.scss'
import { Link } from 'react-router-dom'
import Avatar from '../../Avatar/Avatar'
import {
  AcceptButton,
  CancelButton,
  DeclineButton,
} from '../FriendButton/FriendButton'
import PersonRow, { LoadingRows, PeopleMessage } from '../PersonRow/PersonRow'
import { useFriendList } from '../../../services/friends'
import { personName, toPerson } from '../../../util/person'

// The requests waiting on you, then the ones you sent.
const RequestsTab = () => {
  const incoming = useFriendList('incoming')
  const outgoing = useFriendList('outgoing')

  const error =
    (!incoming.list && incoming.error) || (!outgoing.list && outgoing.error)
  if (error) {
    return (
      <PeopleMessage>
        Couldn't load requests
        <p>{error}</p>
      </PeopleMessage>
    )
  }
  if (
    incoming.loading ||
    outgoing.loading ||
    !incoming.list ||
    !outgoing.list
  ) {
    return <LoadingRows />
  }
  if (!incoming.list.length && !outgoing.list.length) {
    return <PeopleMessage>No requests</PeopleMessage>
  }
  return (
    <div className='requests-tab'>
      {incoming.list.map(user => (
        <div className='request' key={user.friendUID}>
          <Link
            className='photo'
            to={`/user/${user.username}`}
            tabIndex={-1}
            aria-hidden='true'
          >
            <Avatar
              photoUrl={user.photoUrl}
              displayName={user.displayName}
              username={user.username}
            />
          </Link>
          <div className='words'>
            <Link className='person-name' to={`/user/${user.username}`}>
              {personName(user)}
            </Link>
            <div className='answers'>
              <AcceptButton uid={user.friendUID} name={personName(user)} />
              <DeclineButton uid={user.friendUID} name={personName(user)} />
            </div>
          </div>
        </div>
      ))}
      {outgoing.list.length > 0 && (
        <>
          <h2 className='people-label'>Sent</h2>
          <div className='people'>
            {outgoing.list.map(user => (
              <PersonRow key={user.friendUID} person={toPerson(user)}>
                <CancelButton uid={user.friendUID} name={personName(user)} />
              </PersonRow>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export default RequestsTab
