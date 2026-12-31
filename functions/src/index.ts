import { initializeApp } from 'firebase-admin/app'

// The other modules call getFirestore() when they load, so the app has to
// exist before they are required.
initializeApp()

export * from './triggers'
export { processOutbox } from './outbox'
