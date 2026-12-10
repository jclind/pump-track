import React from 'react'
import './Nav.scss'
import { logout } from '../../services/auth'
import { useFriendships } from '../../services/friends'
import { useOwnUsername } from '../../services/username'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AiOutlineHome,
  AiOutlineLineChart,
  AiOutlineUser,
} from 'react-icons/ai'

const Nav = () => {
  const navigate = useNavigate()
  const location = useLocation()
  const onHome = location.pathname === '/'
  // Not the last part of the address, which can be someone's username.
  const onCharts = location.pathname === '/charts'
  const username = useOwnUsername()
  const requestWaiting = useFriendships().incoming.length > 0
  // The signed-in user's own profile and friends pages count as the account
  // tab. Other people's profiles don't.
  const onOwnProfile =
    !!username &&
    (location.pathname === `/user/${username}` ||
      location.pathname.startsWith(`/user/${username}/`))

  const handleLogout = () => {
    logout().then(() => {
      navigate('/')
    })
  }

  return (
    <nav>
      <div className='links'>
        <button
          className={`btn-no-styles home-btn ${
            onHome ? 'active' : ''
          }`}
          onClick={() => navigate('/')}
          aria-label='Home'
          aria-current={onHome ? 'page' : undefined}
        >
          <AiOutlineHome className='icon' />
        </button>
        <button
          className={`btn-no-styles account-btn ${
            onOwnProfile ? 'active' : ''
          }`}
          // Until the lookup returns, the link would be /user/, which no route
          // matches, and a refresh there stays blank.
          disabled={!username}
          onClick={() => navigate(`/user/${username}`)}
          aria-label={
            requestWaiting
              ? 'Your profile, friend request waiting'
              : 'Your profile'
          }
          aria-current={onOwnProfile ? 'page' : undefined}
        >
          <AiOutlineUser className='icon' />
          {requestWaiting && <span className='request-dot' />}
        </button>
        <button
          className={`btn-no-styles exercise-charts-btn ${
            onCharts ? 'active' : ''
          }`}
          onClick={() => navigate('/charts')}
          aria-label='Charts'
          aria-current={onCharts ? 'page' : undefined}
        >
          <AiOutlineLineChart className='icon' />
        </button>
      </div>
      <button className='btn-no-styles logout-btn' onClick={handleLogout}>
        Logout
      </button>
    </nav>
  )
}

export default Nav
