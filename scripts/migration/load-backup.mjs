// Loads a backup.mjs folder into the local Firestore emulator for a
// rehearsal (backend overhaul plan, §5.2). Emulator only.
//
//   node scripts/migration/load-backup.mjs <backup dir>
import { init, die, isProd, readBackup, writeDocs } from './lib.mjs'

if (isProd) die('load-backup.mjs only loads into the emulator')
const dir = process.argv.slice(2).find(a => !a.startsWith('--'))
if (!dir) die('pass the backup folder')
const { db } = init({ writes: true })
const { manifest, docs } = readBackup(dir)
for (const c of manifest.collections) await writeDocs(db, docs[c])
console.log(`loaded ${Object.values(docs).reduce((n, d) => n + d.length, 0)} docs from a backup of ${manifest.projectId} taken ${manifest.finishedAt}`)
process.exit(0)
