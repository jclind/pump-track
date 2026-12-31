# Friendship migration scripts

These scripts move friend data from the old subcollections (`friends`, `incomingFriendRequests`, `outgoingFriendRequests` under each profile) to one `friendships/{uidA_uidB}` doc per pair. They also fix profiles (username, `lastActiveAt`, `numFriends`, totals) and recount the title maps. The backend overhaul plan covers the design in §5 and the PR in row 10.

| Script | What it does |
|---|---|
| `backup.mjs --out <dir>` | Dumps `userProfileData`, `usernames`, `friendRequestEmailLog`, `usersData` (with subcollections), `friendships`, `friendshipMigrations`, and `migrationState` to JSON. Writes `counts.json` (per uid: workouts, exercises, most exercises in one workout) and `manifest.json`. Read-only. |
| `remove-old-model.mjs [--apply]` | Deletes the old friend docs, `lastActive`, `friendshipMigrations`, and `migrationState`. A dry run unless `--apply`. Refuses if a pair was never migrated. |
| `clean-usernames.mjs [--apply] [--names]` | Renames accounts that still have a sign-up name ending in seven digits. A dry run unless `--apply`. Old names stay with their owners. |
| `migrate.mjs --dry-run` | Prints what `--apply` would write. |
| `migrate.mjs --apply` | Builds pair docs with a marker per pair, then fixes profiles and title maps. After a `--reverse` it rebuilds every pair from the old model and prints `rebuild after reverse: N pair docs replaced, M deleted`. A leftover pair doc whose status changes is deleted and then created, never updated, so `onFriendshipWritten` sends no late "accepted" email. |
| `migrate.mjs --verify [--counts <file> --allow-drop N]` | Exits 1 on any failure. Skips the old-model check for marked pairs. With `--counts`, each user may have at most N fewer workouts than the backup. |
| `migrate.mjs --reverse-dry-run`, `--reverse` | Writes the pair docs back to the old model, only for pairs that changed since the migration. Recounts `numFriends` for those users, deletes the markers, and sets `migrationState/friendships` to `reverse`. |
| `migrate.mjs --recount-profiles [--uid U] [--totals-only]` | Recounts `numFriends`, `totalWorkouts`, and `totalExercises`. `--totals-only` leaves `numFriends`. After a `--reverse` it refuses to run without `--totals-only`. |
| `migrate.mjs --recount-titles [--uid U]` | Recounts `workoutTitles` and `exerciseTitles` from the workout and exercise docs. |
| `load-backup.mjs <dir>` | Loads a backup into the local emulator for a rehearsal. Emulator only. |
| `restore.mjs <dir> [--only a,b] [--dry-run]` | Sets every backed-up doc back. Deletes nothing. Last resort. |
| `seed-shape.mjs`, `check.mjs`, `run-test.sh` | Test data and checks for `npm run test:migration`. |

Reports name pairs and profiles by an 8-character hash, never by uid.

## Safety

- Every script runs against the Firestore emulator unless you pass `--prod`. Without `--prod` it needs `FIRESTORE_EMULATOR_HOST` and a `demo-` project.
- `--prod` refuses to run while `FIRESTORE_EMULATOR_HOST` is set. It signs in with application-default credentials (`gcloud auth application-default login`) and uses the default project in `.firebaserc`, or `--project <id>`.
- A `--prod` run that writes (the recounts, `remove-old-model.mjs --apply`, `restore.mjs`) also needs `--backup <dir>`: a `backup.mjs --prod` folder for the same project, under 6 hours old. Dry runs, `--verify`, and `backup.mjs` don't.
- `--stop-after N` (tests only) commits the first N pairs of `--apply`, or the first N writes of `--reverse`, and stops. It's refused with `--prod`.
- `--pause-before-profiles` (tests only) makes `--apply` wait for a line on stdin after the pair writes. It's refused with `--prod`.
- Keep backup folders outside every repo. They hold user data.

## Rehearsal (cutover step 2)

With the emulator running (`npx firebase emulators:start --project demo-pump-track --only firestore`), in a second shell:

```sh
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8085
node scripts/migration/load-backup.mjs "$BACKUP"
node scripts/migration/migrate.mjs --reverse-dry-run   # must print 0 writes besides migrationState
node scripts/migration/migrate.mjs --dry-run
node scripts/migration/migrate.mjs --apply
node scripts/migration/migrate.mjs --verify --counts "$BACKUP/counts.json" --allow-drop 3
node scripts/migration/migrate.mjs --apply             # rerun: 0 writes
node scripts/migration/migrate.mjs --reverse
node scripts/migration/migrate.mjs --apply             # rebuild after reverse
node scripts/migration/migrate.mjs --verify
```

Stop if any `--verify` fails. Stop the emulator afterward; it keeps nothing.

## Cutover (plan §5.3)

Done on 2026-12-09. `migrate.mjs` now refuses `--dry-run`, `--apply`, and both reverse modes with `--prod`.

`PROJECT` is the default project in `.firebaserc`. `BACKUP` is a new folder outside the repo, like `../pump-backup-<date>`. Run each step as its own command, in a quiet evening window.

1. `gcloud auth application-default login` with the account that owns the project. Only when the next steps are ready.
2. Take a backup to rehearse on, `node scripts/migration/backup.mjs --prod --out <a new folder>`, then rehearse on it (above). Step 4 takes the real one.
3. Compare the live ruleset with the repo's `firestore.rules`, then `npx firebase deploy --only firestore:rules,firestore:indexes --project $PROJECT`. Wait until `npx firebase firestore:indexes --project $PROJECT` shows the `friendships` index ready. After an earlier rollback, deploy only `firestore:indexes` here and keep the freeze rules until step 7 is done: a new-client tab left open since then could write a friendship that step 7 deletes.
4. `node scripts/migration/backup.mjs --prod --out "$BACKUP"`. Check `counts.json`.
5. `npx firebase deploy --only functions:onFriendshipWritten,functions:onWorkoutWritten,functions:onExerciseCreated,functions:onExerciseDeleted,functions:addFriend,functions:acceptFriendRequest,functions:removeFriend,functions:removeIncomingRequest,functions:removeOutgoingRequest,functions:getFriendshipStatus,functions:getSuggestedFriends,functions:getUsersFriendData,functions:setUsername,functions:updateActivity,functions:updateTotalWorkoutsAndExercises --project $PROJECT`. Note the time it finishes.
6. Wait 2 minutes past that time. For each of `addFriend`, `acceptFriendRequest`, `removeFriend`, `removeIncomingRequest`, `removeOutgoingRequest`, run `npx firebase functions:log --project $PROJECT --only <name> -n 100`. A 200 after step 5's end means an old version still serves: stop and redeploy.
7. Migrate:
   ```sh
   node scripts/migration/migrate.mjs --prod --dry-run
   node scripts/migration/migrate.mjs --prod --apply --backup "$BACKUP"
   node scripts/migration/migrate.mjs --prod --verify --counts "$BACKUP/counts.json" --allow-drop 3
   ```
   If step 4's backup is over 6 hours old by now, take a new one first.

   Then run `node scripts/migration/migrate.mjs --prod --reverse-dry-run`, which writes nothing. Its tally should list only `delete marker`. Anything else is a pair that changed since `--apply`, which `--verify` doesn't check. After an earlier rollback, deploy `firestore:rules` now.
8. Merge the promotion PR from `main` into `prod`.
9. Run the prod checks in plan §8.
10. After two weeks with no calls to any old callable, remove the old model (below).

## Rollback

Removing the old friend model (plan row 15) ends the rollback. The freeze rules, the old callables, and the ordered steps are in the repo at `92a0289`. They work from a checkout of that commit until `remove-old-model.mjs --prod --apply` runs. After that, only a restore from the backup brings the old docs back.

## Removing the old model (plan row 15)

Each step is its own command. `BACKUP` is a new folder outside the repo.

Steps 4 to 9 need `npx firebase login` and `gcloud auth application-default login`. To go back to the earlier client after step 2, deploy `firestore.rules` from `92a0289` first, then roll back Netlify: that client can't sign anyone up under the new rules. A tab left open from before step 1 has to be refreshed before someone signs up in it.

1. Merge to `main`, then the promotion PR into `prod`. Wait until Netlify has published it. The client before this one writes `lastActive` at sign-up, and step 2's rules refuse that, so the client goes first.
2. Compare the live ruleset with `git show 92a0289:firestore.rules`. If they match, `npx firebase deploy --only firestore:rules --project $PROJECT`.
3. `npx firebase functions:delete addFriend acceptFriendRequest removeFriend removeIncomingRequest removeOutgoingRequest getFriendshipStatus getSuggestedFriends getUsersFriendData setUsername updateActivity updateTotalWorkoutsAndExercises onExerciseCreated onExerciseDeleted --region us-central1 --project $PROJECT`. `onWorkoutWritten`, `onFriendshipWritten`, and `processOutbox` stay.
4. `node scripts/migration/backup.mjs --prod --out "$BACKUP"`.
5. `node scripts/migration/migrate.mjs --prod --verify` must print `verify OK`.
6. `node scripts/migration/remove-old-model.mjs --prod`, a dry run. Read the tally.
7. `node scripts/migration/remove-old-model.mjs --prod --apply --backup "$BACKUP"`.
8. `node scripts/migration/migrate.mjs --prod --recount-titles --backup "$BACKUP"`.
9. `node scripts/migration/migrate.mjs --prod --verify --counts "$BACKUP/counts.json" --allow-drop 3`.
10. `npx firebase ext:uninstall firestore-send-email --project $PROJECT`. Only the old callables wrote `mail`, and it can't be uninstalled after 2027-03-31. `processOutbox` sends today's emails and isn't part of it.
