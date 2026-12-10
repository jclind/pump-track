// Last-resort restore from a backup.mjs folder (backend overhaul plan, §5.5
// step 13). Sets every doc in the backup back to its backed-up data. It
// deletes nothing: a doc created after the backup stays, and the run lists
// how many such top-level docs it found.
//
//   node scripts/migration/restore.mjs <backup dir> [--only a,b] [--dry-run]
//   node scripts/migration/restore.mjs <backup dir> --only userProfileData,usernames --prod --backup <fresh dir>
//
// With --prod, --backup names a second, fresh backup of the current state,
// so the restore itself can be undone.
import { resolve } from 'node:path'
import { init, die, flag, option, isProd, readBackup, writeDocs } from './lib.mjs'

const dir = process.argv[2]
if (!dir || dir.startsWith('--')) die('pass the backup folder first')
if (isProd && option('--backup') && resolve(option('--backup')) === resolve(dir)) {
  die('--backup must be a fresh backup of the current state, not the folder being restored')
}
const dry = flag('--dry-run')
const { db, projectId } = init({ writes: !dry })
const { manifest, docs } = readBackup(dir)
// A rehearsal backup must never land in the real project.
if (isProd && manifest.projectId !== projectId) die(`${dir} is a backup of ${manifest.projectId}, not ${projectId}`)
const only = option('--only')?.split(',') ?? manifest.collections
for (const c of only) if (!manifest.collections.includes(c)) die(`${c} is not in the backup`)
for (const c of only) {
  const backedUp = new Set(docs[c].map(d => d.path))
  const now = await db.collection(c).listDocuments()
  const newer = now.filter(r => !backedUp.has(r.path)).length
  console.log(`${c}: ${dry ? 'would set' : 'setting'} ${docs[c].length} docs; ${newer} top-level docs not in the backup stay as they are`)
  if (!dry) await writeDocs(db, docs[c])
}
process.exit(0)
