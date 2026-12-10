import React, { useEffect, useState } from 'react'
import './FindTab.scss'
import { AiOutlineQrcode, AiOutlineSearch } from 'react-icons/ai'
import FriendButton from '../FriendButton/FriendButton'
import PersonRow, { LoadingRows, PeopleMessage } from '../PersonRow/PersonRow'
import FriendQRModal from '../../FriendQRModal/FriendQRModal'
import {
  getOwnProfile,
  getSuggestedFriends,
  loadErrorMessage,
  searchPeople,
  statusWith,
  useFriendList,
  useFriendships,
} from '../../../services/friends'
import { Person, personName, toPerson } from '../../../util/person'
import { cleanUsername } from '../../../util/username'
import { UserProfileDataType } from '../../../types'

const SEARCH_WAIT_MS = 250

type Search = { text: string; people: Person[]; error: string | null }

const FindTab = () => {
  const friendships = useFriendships()
  const friends = useFriendList('friends').list
  const incoming = useFriendList('incoming').list
  const outgoing = useFriendList('outgoing').list

  // Null while loading, undefined when the load failed.
  const [suggested, setSuggested] = useState<Person[] | null | undefined>(null)
  const [text, setText] = useState('')
  const [search, setSearch] = useState<Search | null>(null)
  const [me, setMe] = useState<UserProfileDataType | null>(null)
  const [isQROpen, setIsQROpen] = useState(false)

  useEffect(() => {
    let live = true
    const load = () => {
      // A list on screen stays put, so a row can't move under a finger.
      getSuggestedFriends().then(res => {
        if (live) setSuggested(shown => (shown?.length ? shown : res))
      })
      getOwnProfile()
        .then(res => {
          if (live) setMe(res)
        })
        .catch(error => console.log(error))
    }
    load()
    // What didn't load offline loads once the signal is back.
    window.addEventListener('online', load)
    return () => {
      live = false
      window.removeEventListener('online', load)
    }
  }, [])

  const typed = text.trim()
  useEffect(() => {
    if (!typed) return
    let live = true
    const done = (people: Person[], error: string | null) => {
      if (live) setSearch({ text: typed, people, error })
    }
    const timer = setTimeout(() => {
      searchPeople(typed).then(
        people => done(people, null),
        error => {
          console.log(error)
          done([], loadErrorMessage(error))
        }
      )
    }, SEARCH_WAIT_MS)
    return () => {
      live = false
      clearTimeout(timer)
      // So the same text typed again doesn't show an old answer.
      setSearch(null)
    }
  }, [typed])

  const row = (person: Person, detail?: string) => (
    <PersonRow key={person.uid} person={person} detail={detail}>
      {friendships.loaded && (
        <FriendButton
          uid={person.uid}
          name={personName(person)}
          status={statusWith(friendships, person.uid)}
        />
      )}
    </PersonRow>
  )

  // The search finds names and usernames that start with the text. People
  // already on screen somewhere match on any part of theirs, at once.
  const results = () => {
    const found = new Map<string, Person>()
    const known = [
      ...[friends, incoming, outgoing].flatMap(l => (l ?? []).map(toPerson)),
      ...(suggested ?? []),
    ]
    const handle = cleanUsername(typed)
    known
      .filter(
        p =>
          personName(p).toLowerCase().includes(typed.toLowerCase()) ||
          (handle && p.username.includes(handle))
      )
      .forEach(p => found.set(p.uid, p))
    const answer = search?.text === typed ? search : null
    answer?.people.forEach(p => found.set(p.uid, p))

    if (found.size) {
      return (
        <div className='people'>
          {[...found.values()].map(p => row(p, `@${p.username}`))}
        </div>
      )
    }
    if (!answer) return <LoadingRows />
    return (
      <PeopleMessage>
        {answer.error ? (
          <>
            Couldn't search
            <p>{answer.error}</p>
          </>
        ) : (
          'No one by that name'
        )}
      </PeopleMessage>
    )
  }

  return (
    <div className='find-tab'>
      <div className='friends-search'>
        <label className='field'>
          <AiOutlineSearch className='icon' aria-hidden />
          <input
            type='search'
            placeholder='Name or username'
            aria-label='Name or username'
            autoComplete='off'
            autoCapitalize='none'
            spellCheck={false}
            value={text}
            onChange={e => setText(e.target.value)}
          />
        </label>
        <button
          type='button'
          className='qr-btn'
          aria-label='Show your QR code'
          disabled={!me}
          onClick={() => setIsQROpen(true)}
        >
          <AiOutlineQrcode className='icon' aria-hidden />
        </button>
      </div>

      {typed ? (
        <div className='search-results'>{results()}</div>
      ) : suggested === undefined ? (
        <>
          <h2 className='people-label'>Suggested</h2>
          <PeopleMessage>Couldn't load suggestions</PeopleMessage>
        </>
      ) : suggested === null || suggested.length > 0 ? (
        <>
          <h2 className='people-label'>Suggested</h2>
          {suggested ? (
            <div className='people'>{suggested.map(p => row(p))}</div>
          ) : (
            <LoadingRows />
          )}
        </>
      ) : null}

      {me && (
        <FriendQRModal
          isOpen={isQROpen}
          setIsOpen={setIsQROpen}
          name={me.displayName}
          username={me.username}
        />
      )}
    </div>
  )
}

export default FindTab
