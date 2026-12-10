import React from 'react'
import './PersonRow.scss'
import { Link } from 'react-router-dom'
import Skeleton from '@mui/material/Skeleton'
import Avatar from '../../Avatar/Avatar'
import styles from '../../../_exports.module.scss'
import { Person, personName } from '../../../util/person'

type PersonRowProps = {
  person: Person
  detail?: string
  // The row's button. It sits outside the link, so it isn't part of it.
  children?: React.ReactNode
}

const PersonRow = ({ person, detail, children }: PersonRowProps) => (
  <div className='person-row'>
    <Link className='person' to={`/user/${person.username}`}>
      {/* The name is right beside it, so a screen reader skips the photo. */}
      <div className='photo' aria-hidden='true'>
        <Avatar
          photoUrl={person.photoUrl}
          displayName={person.displayName}
          username={person.username}
        />
      </div>
      <div className='words'>
        <div className='person-name'>{personName(person)}</div>
        {detail && <div className='detail'>{detail}</div>}
      </div>
    </Link>
    {children}
  </div>
)

// Three rows of placeholders, the same height as real ones.
export const LoadingRows = () => (
  <div className='people' aria-busy='true'>
    {[0, 1, 2].map(n => (
      <div className='person-row' key={n}>
        <div className='person'>
          <Skeleton
            sx={{ bgcolor: styles.tertiaryBackground, flexShrink: 0 }}
            variant='circular'
            width={44}
            height={44}
          />
          <Skeleton
            sx={{ bgcolor: styles.tertiaryBackground }}
            variant='rounded'
            width={120}
            height={14}
          />
        </div>
      </div>
    ))}
  </div>
)

// Empty and error messages, in a box as tall as three rows.
export const PeopleMessage = ({ children }: { children: React.ReactNode }) => (
  <div className='people people-message'>{children}</div>
)

export default PersonRow
