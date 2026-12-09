import React, { useState } from 'react'
import './Avatar.scss'

type AvatarProps = {
  photoUrl?: string | null
  displayName?: string | null
  username?: string | null
  className?: string
}

// The name to show: the display name, or the username when the display name
// is missing or only whitespace.
const nameOf = (displayName?: string | null, username?: string | null) =>
  displayName?.trim() || username?.trim() || ''

// "Alex Tester" -> "AT", "blair" -> "B". Falls back to the username.
export const getInitials = (
  displayName?: string | null,
  username?: string | null
) => {
  const words = nameOf(displayName, username).split(/\s+/)
  const letters = words
    .filter(Boolean)
    .slice(0, 2)
    .map(word => Array.from(word)[0])
  return letters.join('').toUpperCase()
}

// A user's photo, or their initials in a circle when there is no photo or it
// fails to load. Fills its container, so the container sets the size.
const Avatar = ({ photoUrl, displayName, username, className }: AvatarProps) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const label = nameOf(displayName, username) || 'profile'

  if (photoUrl && failedUrl !== photoUrl) {
    return (
      <img
        className={['avatar', className].filter(Boolean).join(' ')}
        src={photoUrl}
        alt={label}
        onError={() => setFailedUrl(photoUrl)}
      />
    )
  }

  return (
    <div
      className={['avatar', 'avatar-initials', className]
        .filter(Boolean)
        .join(' ')}
      role='img'
      aria-label={label}
    >
      <svg viewBox='0 0 40 40' aria-hidden='true'>
        <text x='20' y='20' textAnchor='middle' dominantBaseline='central'>
          {getInitials(displayName, username)}
        </text>
      </svg>
    </div>
  )
}

export default Avatar
