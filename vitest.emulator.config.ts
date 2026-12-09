import { mergeConfig } from 'vitest/config'
import base from './vite.config'

// Runs tests/sdk against the Firebase emulators with the real SDK.
// `npm run test:sdk` starts the emulators first. mergeConfig would join the
// include lists, so include is set after the merge.
const config = mergeConfig(base, {
  test: { testTimeout: 60000, hookTimeout: 60000 },
})
config.test!.include = ['tests/sdk/**/*.test.ts']
export default config
