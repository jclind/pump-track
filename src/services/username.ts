// Changing your own username. The old one stays yours, so links to it keep
// working.
import { useEffect, useState } from 'react'
import { doc, getDocFromServer, runTransaction } from 'firebase/firestore'
import { cacheUsername, getUsername, watchOwnProfile } from './auth'
import { auth, db } from './firestore'
import { forgetProfile } from './friends'
import { isOffline } from './sync'
import { USERNAME_CHANGES_MAX } from '../util/username'

export const USERNAME_TAKEN = 'Taken'
export const USERNAME_OFFLINE = "You're offline"
export const USERNAME_NO_MORE = "You can't change it again"
export const USERNAME_FAILED = "Couldn't save that. Try again."

// The message is what the dialog shows.
class UsernameError extends Error {}

const errorCode = (error: unknown) => (error as { code?: string } | null)?.code

// Who a name belongs to and which one you use, as the server has it now.
const serverSays = async (uid: string, name: string) => {
  const [profile, owner] = await Promise.all([
    getDocFromServer(doc(db, 'userProfileData', uid)),
    getDocFromServer(doc(db, 'usernames', name)),
  ])
  if (profile.data()?.username === name) return 'yours'
  return owner.exists() && owner.data().uid !== uid ? 'taken' : 'free'
}

// Throws an Error whose message can be shown. A transaction needs the server,
// so this never waits in the offline queue, and nothing on screen changes
// before the server says yes.
export const changeUsername = async (name: string) => {
  const uid = auth.currentUser?.uid
  if (!uid) throw new Error(USERNAME_FAILED)
  if (isOffline()) throw new Error(USERNAME_OFFLINE)
  const profileRef = doc(db, 'userProfileData', uid)
  const nameRef = doc(db, 'usernames', name)
  try {
    await runTransaction(db, async tx => {
      const [profile, owner] = await Promise.all([
        tx.get(profileRef),
        tx.get(nameRef),
      ])
      const { username, usernameChanges = 0 } = profile.data() ?? {}
      // A save that went through but lost its reply, tried again.
      if (username === name) return
      if (owner.exists() && owner.data().uid !== uid) {
        throw new UsernameError(USERNAME_TAKEN)
      }
      if (usernameChanges >= USERNAME_CHANGES_MAX) {
        throw new UsernameError(USERNAME_NO_MORE)
      }
      if (!owner.exists()) tx.set(nameRef, { uid })
      tx.update(profileRef, {
        username: name,
        usernameChanges: usernameChanges + 1,
      })
    })
  } catch (error) {
    if (error instanceof UsernameError) throw error
    console.log(error)
    // The save may have gone through with its reply lost, or lost a race to
    // another person or another tab of yours. Only the server knows.
    const now = await serverSays(uid, name).catch(() => null)
    if (now !== 'yours') {
      const offline = !now || errorCode(error) === 'unavailable'
      throw new Error(
        now === 'taken'
          ? USERNAME_TAKEN
          : offline
            ? USERNAME_OFFLINE
            : USERNAME_FAILED,
        { cause: error }
      )
    }
  }
  cacheUsername(uid, name)
  forgetProfile(uid)
}

// Your username, '' until it's known. Follows a change made on another
// device, which the cached copy alone would miss.
export const useOwnUsername = () => {
  const [username, setUsername] = useState('')

  useEffect(() => {
    let live = true
    let stop = () => {}
    getUsername().then(name => {
      if (!live) return
      setUsername(name || '')
      const uid = auth.currentUser?.uid
      stop = watchOwnProfile((profile, fromCache) => {
        // Right after a change the local copy can still hold the old name.
        if (!uid || fromCache || !profile.username) return
        cacheUsername(uid, profile.username)
        setUsername(profile.username)
      })
    })
    return () => {
      live = false
      stop()
    }
  }, [])

  return username
}
