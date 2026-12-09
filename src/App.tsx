import SyncStatus from './Components/SyncStatus/SyncStatus'
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import Modal from 'react-modal'
import { auth, emulatorsOn } from './services/firestore'
import { AiFillGoogleCircle } from 'react-icons/ai'
import {
  getUsername,
  signupWithGoogle,
  updateUserActivity,
} from './services/auth'
import {
  SEEDED_TEST_ACCOUNTS,
  TestAccount,
  newTestAccount,
} from './services/testAccounts'
import { User } from 'firebase/auth'
import toast, { Toaster } from 'react-hot-toast'
import { Lottie } from 'lottie-react'
import loadingAnimationData from './assets/animations/page-loading.json'
import Home from './Pages/Home'
import { Route, Routes } from 'react-router-dom'
import Layout from './Components/Layout/Layout'
import Account from './Pages/Account/Account'
import { PUMP_TRACK_LS_USERNAME } from './services/PUMP_TRACK_LS'
import Friends from './Pages/Friends/Friends'
import IncomingRequests from './Components/FriendsPage/IncomingRequests/IncomingRequests'
import OutgoingRequests from './Components/FriendsPage/OutgoingRequests/OutgoingRequests'
import NotFound from './Components/NotFound/NotFound'
import { signInErrorMessage } from './util/errorMessage'

import * as Sentry from '@sentry/react'

// chart.js and moment are only needed here, so they load with this page.
const loadCharts = () => import('./Pages/Charts/Charts')
const Charts = lazy(loadCharts)
const CHARTS_PRELOAD_MS = 3000

Sentry.init({
  dsn: import.meta.env.VITE_SENTRY_DSN,
  integrations: [
    Sentry.browserTracingIntegration(),
    Sentry.replayIntegration(),
  ],
  // Performance Monitoring
  tracesSampleRate: 1.0, // Capture 100% of the transactions
  // Session Replay
  replaysSessionSampleRate: 0.1, // This sets the sample rate at 10%. You may want to change it to 100% while in development and then sample at a lower rate in production.
  replaysOnErrorSampleRate: 1.0, // If you're not already sampling the entire session, change the sample rate to 100% when sampling sessions where errors occur.
})

Modal.setAppElement('#root')

// idle: nothing running. waiting: the Google popup is open. finishing: Google
// returned a user and the profile is loading or being created.
type SignInPhase = 'idle' | 'waiting' | 'finishing'

// Firebase takes 8 to 10 s to notice a closed popup. The page getting focus
// back is a faster sign, so the button frees itself this long after that.
const POPUP_FOCUS_RESET_MS = 500

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [authLoading, setAuthLoading] = useState(true)

  const [signInPhase, setSignInPhase] = useState<SignInPhase>('idle')
  // Counts clicks, so a superseded sign-in can't change the button.
  const signInAttempt = useRef(0)
  const signInFinishing = signInPhase === 'finishing'

  const [showLoadingOverlay, setShowLoadingOverlay] = useState(true)

  useEffect(() => {
    if (authLoading || signInFinishing) {
      setShowLoadingOverlay(true)
    } else {
      const timeoutId = setTimeout(() => {
        setShowLoadingOverlay(false)
      }, 100)
      return () => clearTimeout(timeoutId)
    }
  }, [authLoading, signInFinishing])

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(userInstance => {
      if (userInstance) {
        getUsername().then(() => {
          // The lookup can wait on a sign-up for seconds, and the user may
          // have signed out meanwhile.
          if (auth.currentUser?.uid !== userInstance.uid) return
          setUser(userInstance)
          updateUserActivity()
        })
      } else {
        setUser(null)
        localStorage.removeItem(PUMP_TRACK_LS_USERNAME)
      }
      setAuthLoading(false)
    })

    return () => unsubscribe()
  }, [])

  // Gives up on the overlay if loading hangs. The overlay never covers the
  // Google popup, so this only times the page load and the profile work after
  // Google returns. A sign-up still running when it fires signs the user in
  // through the auth listener once it finishes.
  useEffect(() => {
    if (!showLoadingOverlay) return
    const timeoutId = setTimeout(() => {
      toast.error('Loading is taking too long. Try refreshing.', {
        position: 'bottom-center',
      })
      setShowLoadingOverlay(false)
    }, 10000)
    return () => clearTimeout(timeoutId)
  }, [showLoadingOverlay])

  // Closing the popup gives the page focus back long before Firebase rejects.
  // The popup promise stays pending, so a late success still signs in.
  useEffect(() => {
    if (signInPhase !== 'waiting') return
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => {
      clearTimeout(timeoutId)
      timeoutId = setTimeout(() => {
        setSignInPhase(phase => (phase === 'waiting' ? 'idle' : phase))
      }, POPUP_FOCUS_RESET_MS)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      clearTimeout(timeoutId)
    }
  }, [signInPhase])

  // Fetched early, so Charts still opens if the signal drops later.
  const signedIn = Boolean(user)
  useEffect(() => {
    if (!signedIn) return
    const timer = setTimeout(() => {
      loadCharts().catch(() => {})
    }, CHARTS_PRELOAD_MS)
    return () => clearTimeout(timer)
  }, [signedIn])

  // A second click opens a new popup, and Firebase cancels the first one with
  // auth/cancelled-popup-request, which shows nothing.
  const handleSignup = (testAccount?: TestAccount) => {
    const attempt = ++signInAttempt.current
    const isCurrent = () => signInAttempt.current === attempt
    // Test accounts skip the popup, so they go straight to the overlay.
    setSignInPhase(testAccount ? 'finishing' : 'waiting')
    signupWithGoogle(testAccount, () => {
      if (isCurrent()) setSignInPhase('finishing')
    })
      .catch(err => {
        const message = signInErrorMessage(err)
        if (message) toast.error(message, { position: 'bottom-center' })
      })
      .finally(() => {
        if (isCurrent()) setSignInPhase('idle')
      })
  }
  const waitingForGoogle = signInPhase === 'waiting'

  return (
    <div className='App'>
      <div
        className={`loading-overlay ${
          showLoadingOverlay ? 'visible' : 'hidden'
        }`}
      >
        <div className='animation'>
          <Lottie src={loadingAnimationData} autoplay loop />
        </div>
      </div>
      <Toaster />
      {user && <SyncStatus uid={user.uid} />}
      {user ? (
        <Routes>
          <Route
            path='/'
            element={
              <Layout>
                <Home
                  user={user}
                  setShowLoadingOverlay={setShowLoadingOverlay}
                />
              </Layout>
            }
          />

          <Route
            path='/user/:username'
            element={
              <Layout>
                <Account />
              </Layout>
            }
          />
          <Route
            path='user/:username/friends'
            element={
              <Layout>
                <Friends />
              </Layout>
            }
          >
            <Route path='incoming' element={<IncomingRequests />} />
            <Route path='outgoing' element={<OutgoingRequests />} />
          </Route>
          <Route
            path='/charts'
            element={
              <Layout>
                <Suspense fallback={null}>
                  <Charts />
                </Suspense>
              </Layout>
            }
          />
          <Route
            path='*'
            element={
              <Layout>
                <NotFound
                  title='Page not found'
                  message="There's nothing at this address."
                />
              </Layout>
            }
          />
        </Routes>
      ) : (
        <main className='login-container'>
          <h1>Pump Track</h1>
          <button
            type='button'
            className='btn-no-styles google-signup-btn'
            onClick={() => handleSignup()}
            disabled={signInFinishing}
            aria-busy={waitingForGoogle}
          >
            <AiFillGoogleCircle className='icon' aria-hidden />
            {/* Both labels share one grid cell, so the button keeps the width
                of the longer one in every state. */}
            <span className='label-stack'>
              <span className={waitingForGoogle ? 'label-hidden' : undefined}>
                Sign In With Google
              </span>
              <span className={waitingForGoogle ? undefined : 'label-hidden'}>
                Waiting for Google…
              </span>
            </span>
          </button>
          {emulatorsOn && (
            <>
              {SEEDED_TEST_ACCOUNTS.map(account => (
                <button
                  key={account.sub}
                  className='btn-no-styles google-signup-btn'
                  onClick={() => handleSignup(account)}
                >
                  Sign in as {account.name}
                </button>
              ))}
              <button
                className='btn-no-styles google-signup-btn'
                onClick={() => handleSignup(newTestAccount())}
              >
                Sign up as a new test user
              </button>
            </>
          )}
        </main>
      )}
    </div>
  )
}

export default App
