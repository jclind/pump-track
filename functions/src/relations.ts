import { getFirestore } from 'firebase-admin/firestore'

export type FriendsStatusType = 'friends' | 'incoming' | 'outgoing' | 'not_friends'

// A friendships doc id is the two uids sorted and joined with _.
export const pairId = (a: string, b: string) => (a < b ? `${a}_${b}` : `${b}_${a}`)

// Reads friendships/{pair} and answers from currUID's side. Writes nothing.
export const getFriendshipStatusFunc = async (
  currUID: string,
  friendUID: string
): Promise<FriendsStatusType> => {
  const snap = await getFirestore().doc(`friendships/${pairId(currUID, friendUID)}`).get()
  const data = snap.data()
  if (!data) return 'not_friends'
  if (data.status === 'accepted') return 'friends'
  if (data.status === 'pending') {
    return data.requester === currUID ? 'outgoing' : 'incoming'
  }
  return 'not_friends'
}
