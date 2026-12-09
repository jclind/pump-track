#!/bin/sh
# Migration round trip (backend overhaul plan, §5.2 and row 10). Needs the
# Firestore emulator: npm run test:migration runs it after tests/migration/.
set -e
M=scripts/migration
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
: "${FIRESTORE_EMULATOR_HOST:?run inside firebase emulators:exec}"
curl -sf -X DELETE "http://$FIRESTORE_EMULATOR_HOST/emulator/v1/projects/${GCLOUD_PROJECT:-demo-pump-track}/databases/(default)/documents" > /dev/null
node $M/seed-shape.mjs
node $M/check.mjs old > "$T/old-0.json"
echo '--- dry run'; node $M/migrate.mjs --dry-run
echo '--- verify before apply (must fail)'; if node $M/migrate.mjs --verify > /dev/null; then echo 'FAIL verify passed before apply'; exit 1; fi
echo '--- apply'; node $M/migrate.mjs --apply | grep -E 'writes \('
echo '--- verify'; node $M/migrate.mjs --verify
echo '--- rerun writes 0'; node $M/migrate.mjs --apply | grep -E '^0 writes'
node $M/check.mjs snapshot > "$T/pairs-1.json"
echo '--- reverse with no changes touches no old doc'; node $M/migrate.mjs --reverse | grep -E 'writes besides'
node $M/check.mjs old > "$T/old-1.json"
cmp "$T/old-0.json" "$T/old-1.json" || { echo 'FAIL old model changed by a reverse with no changes'; exit 1; }
echo 'old model identical after reverse'
echo '--- reverse dry run after reverse prints 0'; node $M/migrate.mjs --reverse-dry-run | grep -E '^--reverse-dry-run: 0 writes'
echo '--- apply after reverse (a rebuild; the pair snapshot stays identical)'; node $M/migrate.mjs --apply | grep -E 'rebuild after reverse: 0 pair docs replaced, 0 deleted'
node $M/check.mjs snapshot > "$T/pairs-2.json"
cmp "$T/pairs-1.json" "$T/pairs-2.json" || { echo 'FAIL pairs changed after round trip'; exit 1; }
echo 'pairs identical after round trip'
node $M/migrate.mjs --verify
echo '--- live changes after cutover, then reverse'; node $M/check.mjs live
node $M/migrate.mjs --reverse
node $M/check.mjs afterlive
echo '--- apply after reverse rebuilds the live pair from the old model'; node $M/migrate.mjs --apply | grep -E 'rebuild after reverse'
node $M/check.mjs rebuilt
node $M/migrate.mjs --verify
echo 'run-test.sh passed'
