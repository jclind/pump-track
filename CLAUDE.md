# pump-track

## Releases

- Netlify deploys the `prod` branch. Work lands on `main` first, then moves to prod with a main→prod promotion PR.
- Bump `version` in package.json before opening a promotion PR into `prod`, or consciously decide not to. Nothing reads it today (not in the UI, not in manifest.json), so a missed bump is silent.
- Firebase functions deploy manually from `functions/`, never through Netlify.
- `firestore.freeze.rules` (deployed with `--config firebase.freeze.json`) is only for a friendship rollback. It must match `firestore.rules` except the `friendships` block, so change both together. `tests/rules/freeze-match.test.mjs` checks that, and `tests/rules/freeze-rules.test.mjs` checks how the freeze rules behave.

## Local testing

- `npm run dev:emu` builds the functions, starts the Auth, Firestore, and Functions emulators (project `demo-pump-track`), seeds two test users, and serves the app at http://127.0.0.1:3000. The emulator UI is at http://127.0.0.1:4000. Stopping it throws all the data away, and the next start reseeds.
- The login page then shows "Sign in as Alex Tester", "Sign in as Blair Tester", and "Sign up as a new test user". They skip the Google popup, which a session driving the browser can't reach. The prod build has none of this.
- Two users at once: sign in as one at `127.0.0.1:3000` and the other at `localhost:3000`. The two addresses keep separate sign-ins in the same browser.
- The emulators run `firestore.rules` and the functions from this checkout, and reload rules on save. They can't show real cold starts or real Google sign-in, so do one real sign-in on prod after a promotion that touches sign-in.
- Test accounts live in `src/services/testAccounts.ts`, their workouts in `scripts/seed-emulators.mjs`. The seed script also adds ten invented people with no sign-in, so Alex starts with friends, requests both ways, and suggestions. Alex and Blair start unconnected.
- `ui-check.json` lists the friends screens and signs in as Alex by itself, so start `npm run dev:emu` first. A state that says "could not check" in a full run usually passes on its own, because the test tabs share the emulator's connections.
- Emulator tests need Java 21 or later. `npm run test:rules` checks `firestore.rules` on the Firestore emulator (tests in `tests/rules/`). `npm run test:functions` builds the functions and calls them on the Auth, Firestore, and Functions emulators (tests in `tests/functions/`). `npm run test:migration` runs the migration scripts on seeded emulator data (`tests/migration/`, then `scripts/migration/run-test.sh`). Each script starts its own emulators with `emulators:exec` and stops them when the tests end, so stop `npm run dev:emu` first, since both use the same ports. CI runs all three after the vitest suite.
- The tests use `node:test`, not vitest. `@firebase/rules-unit-testing` stays pinned at 5.0.2, because 6.x needs `firebase` 13 and the app is on 12.

## Usernames

- `usernames/{name}` says who holds a name, and `username` on the profile says which one they use now. A rename keeps the old name with its owner, so old links and QR codes work, and one account can hold several names. Compare accounts by uid, never by username (`isOwnUsername`).
- The pattern and the reserved names are in both `src/util/username.ts` and `firestore.rules`. A test checks that they match.

## Friend emails

- `onFriendshipWritten` writes `outbox/{eventId}`, and `processOutbox` (`functions/src/outbox.ts`) sends it through Gmail. The Gmail address and its app password are the Firebase secrets `SMTP_USER` and `SMTP_PASSWORD`. The repo is public, so neither goes in a commit.
- On the emulators `processOutbox` builds the email and sends nothing.
- Keep the `firestore-send-email` extension until the old friend model is removed. A friendship rollback brings back callables that write `mail`, which only the extension sends.
- Deploy `processOutbox` before `onFriendshipWritten` when both are new. A new trigger can take minutes to start, and it misses docs created before that.
