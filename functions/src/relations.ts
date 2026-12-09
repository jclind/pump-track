import { getFirestore, DocumentSnapshot } from 'firebase-admin/firestore'

const firestore = getFirestore()

export const INCOMING_FRIEND_REQUESTS = 'incomingFriendRequests'
export const OUTGOING_FRIEND_REQUESTS = 'outgoingFriendRequests'
export const FRIENDS = 'friends'

type FriendsStatusType = 'friends' | 'incoming' | 'outgoing' | 'not_friends'

export type FriendsData = {
  friendUID: string
  friendUsername: string
  date: number
}

export type UserProfileDataType = {
  createdAt: number
  displayName: string
  photoUrl: string
  username: string
  totalWorkouts: number
  totalExercises: number
  lastActive?: number
}

export type CombinedFriendsData = FriendsData & UserProfileDataType

export const relationRef = (uid: string, collection: string, otherUID: string) =>
  firestore.doc(`userProfileData/${uid}/${collection}/${otherUID}`)

export const relationRefs = (currUID: string, friendUID: string) => [
  relationRef(currUID, FRIENDS, friendUID),
  relationRef(currUID, OUTGOING_FRIEND_REQUESTS, friendUID),
  relationRef(currUID, INCOMING_FRIEND_REQUESTS, friendUID),
]

// Takes the snapshots of relationRefs, in that order.
export const statusFromSnapshots = (
  snapshots: DocumentSnapshot[]
): FriendsStatusType => {
  const [friends, outgoing, incoming] = snapshots
  if (friends.exists) return 'friends'
  if (outgoing.exists) return 'outgoing'
  if (incoming.exists) return 'incoming'
  return 'not_friends'
}

export const getFriendshipStatusFunc = async (
  currUID: string,
  friendUID: string
): Promise<FriendsStatusType> =>
  statusFromSnapshots(
    await firestore.getAll(...relationRefs(currUID, friendUID))
  )
