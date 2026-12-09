// Shared setup for the rules tests. `npm run test:rules` starts the Firestore
// emulator and sets FIRESTORE_EMULATOR_HOST before these run.
import { readFileSync } from 'node:fs'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'

export const A = 'alice'
export const B = 'bob'
export const C = 'carol'

// The shape signupWithGoogle in src/services/auth.ts writes.
export const profileData = (username, extra = {}) => ({
  createdAt: 1700000000000,
  displayName: username,
  photoUrl: '',
  username,
  totalWorkouts: 0,
  totalExercises: 0,
  lastActive: 1700000000000,
  ...extra,
})

const emulatorHost = () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':')
  return { host, port: Number(port) }
}

export const setupEnv = rulesFile =>
  initializeTestEnvironment({
    projectId: 'demo-pump-track',
    firestore: { rules: readFileSync(rulesFile, 'utf8'), ...emulatorHost() },
  })

// Clears the database, then gives A and B a profile and a username. C is
// signed in but has neither.
export const seed = async env => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async ctx => {
    const f = ctx.firestore()
    for (const u of [A, B]) {
      await setDoc(doc(f, 'userProfileData', u), profileData(u + 'name'))
      await setDoc(doc(f, 'usernames', u + 'name'), { uid: u })
    }
  })
}
