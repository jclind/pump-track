import { initializeApp } from 'firebase-admin/app'

// The other modules call getFirestore() when they load, so the app has to
// exist before they are required.
initializeApp()

export {
  INCOMING_FRIEND_REQUESTS,
  OUTGOING_FRIEND_REQUESTS,
  FRIENDS,
  getFriendshipStatusFunc,
} from './relations'
export type { UserProfileDataType, CombinedFriendsData } from './relations'
export * from './callables'
export * from './triggers'
