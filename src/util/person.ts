// The bits of a profile the friends pages show.
export type Person = {
  uid: string
  username: string
  displayName: string
  photoUrl: string
}

export const personName = (person: {
  displayName: string
  username: string
}) => person.displayName.trim() || person.username

export const toPerson = (friend: {
  friendUID: string
  username: string
  displayName: string
  photoUrl: string
}): Person => ({
  uid: friend.friendUID,
  username: friend.username,
  displayName: friend.displayName,
  photoUrl: friend.photoUrl,
})

export const workoutCount = (total: number | undefined) => {
  const n = total ?? 0
  return `${n.toLocaleString('en-US')} workout${n === 1 ? '' : 's'}`
}
