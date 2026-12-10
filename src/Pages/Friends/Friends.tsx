import React, { useEffect, useState } from 'react'
import './Friends.scss'
import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom'
import { useFriendships } from '../../services/friends'
import { isOwnUsername } from '../../services/auth'

const Friends = () => {
  const { username } = useParams()
  const navigate = useNavigate()
  const [notYours, setNotYours] = useState(false)

  // Live, so the counts change the moment a request is answered.
  const { ready, friends, incoming } = useFriendships()

  // The lists are always your own, so anyone else's address sends you home.
  // One with a username you used to have is still yours.
  useEffect(() => {
    if (!username) return
    let live = true
    isOwnUsername(username).then(own => {
      if (live) setNotYours(own === false)
    })
    return () => {
      live = false
    }
  }, [username])

  useEffect(() => {
    if (notYours) navigate('/', { replace: true })
  }, [notYours, navigate])

  return (
    <div className='friends-page'>
      {/* Not a <nav>: the app styles that element as its top bar. */}
      <div className='friends-tabs' role='navigation' aria-label='Friends'>
        <NavLink to='.' end>
          Friends {ready && friends.length > 0 && friends.length}
        </NavLink>
        <NavLink to='requests'>
          Requests
          {ready && incoming.length > 0 && (
            <span className='count'>{incoming.length}</span>
          )}
        </NavLink>
        <NavLink to='find'>Find</NavLink>
      </div>
      {!notYours && <Outlet />}
    </div>
  )
}

export default Friends
