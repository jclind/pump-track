import { defineConfig } from 'vitest/config'

// Runs the app's own sign-up and workout code against the Auth and Firestore emulators.
// `npm run test:client` starts them. The config is pinned here so this suite
// can never reach a real project.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/client/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    env: {
      VITE_USE_EMULATORS: 'true',
      VITE_FIREBASE_API_KEY: 'demo-key',
      VITE_FIREBASE_AUTH_DOMAIN: 'demo-pump-track.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'demo-pump-track',
      VITE_FIREBASE_STORAGE_BUCKET: 'demo-pump-track.appspot.com',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '0',
      VITE_FIREBASE_APP_ID: 'demo',
    },
  },
})
