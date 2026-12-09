// Shared setup for the migration scripts (backend overhaul plan, row 10).
//
// Every script runs against the Firestore emulator unless --prod is passed.
// Without --prod it needs FIRESTORE_EMULATOR_HOST and a demo-* project id.
// With --prod it refuses FIRESTORE_EMULATOR_HOST, signs in with
// application-default credentials, and takes the project id from --project
// or the default in .firebaserc. A script that writes in --prod also needs
// --backup <dir>, a folder backup.mjs wrote in the last BACKUP_MAX_AGE_H
// hours for the same project.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(new URL('../../functions/package.json', import.meta.url))
const { initializeApp, applicationDefault } = require('firebase-admin/app')
const { getFirestore, Timestamp, GeoPoint, FieldValue } = require('firebase-admin/firestore')
export { Timestamp, FieldValue }

export const BACKUP_MAX_AGE_H = 6

export const args = process.argv.slice(2)
export const flag = name => args.includes(name)
export const option = name => {
  const i = args.indexOf(name)
  if (i === -1) return undefined
  const v = args[i + 1]
  if (v === undefined || v.startsWith('--')) die(`${name} needs a value`)
  return v
}
export const die = (msg, code = 2) => {
  console.error(msg)
  process.exit(code)
}

export const isProd = flag('--prod')

const defaultProject = () => {
  const rc = new URL('../../.firebaserc', import.meta.url)
  if (!existsSync(rc)) return undefined
  return JSON.parse(readFileSync(rc, 'utf8')).projects?.default
}

// Returns a Firestore handle and the project id. `writes` says whether this
// run writes, which in --prod requires a fresh backup.
export const init = ({ writes }) => {
  let projectId
  if (isProd) {
    if (process.env.FIRESTORE_EMULATOR_HOST) die('--prod with FIRESTORE_EMULATOR_HOST set. Unset it first.')
    projectId = option('--project') || defaultProject()
    if (!projectId) die('--prod needs --project <id> or a default project in .firebaserc')
    if (writes) requireFreshBackup(projectId)
    initializeApp({ projectId, credential: applicationDefault() })
  } else {
    if (!process.env.FIRESTORE_EMULATOR_HOST) die('No FIRESTORE_EMULATOR_HOST. Start the emulator, or pass --prod for the real project.')
    projectId = process.env.GCLOUD_PROJECT || 'demo-pump-track'
    if (!projectId.startsWith('demo-')) die(`Emulator runs use a demo- project, not ${projectId}`)
    initializeApp({ projectId })
  }
  return { db: getFirestore(), projectId }
}

const requireFreshBackup = projectId => {
  const dir = option('--backup')
  if (!dir) die(`--prod writes need --backup <dir>, a backup.mjs folder under ${BACKUP_MAX_AGE_H} hours old`)
  const file = join(dir, 'manifest.json')
  if (!existsSync(file)) die(`No manifest.json in ${dir}. Run backup.mjs --prod first.`)
  const m = JSON.parse(readFileSync(file, 'utf8'))
  if (m.projectId !== projectId) die(`Backup is of ${m.projectId}, not ${projectId}`)
  const ageH = (Date.now() - Date.parse(m.finishedAt)) / 3600000
  if (!(ageH >= 0 && ageH < BACKUP_MAX_AGE_H)) die(`Backup in ${dir} is ${ageH.toFixed(1)} hours old. Take a new one.`)
}

export const pairId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)
// Reports name pairs and profiles by this hash, never by uid.
export const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 8)
export const OLD = { friends: 'friends', incoming: 'incomingFriendRequests', outgoing: 'outgoingFriendRequests' }

export const countOf = async query => (await query.count().get()).data().count

// JSON encoding for backups. Firestore types become tagged objects so a
// restore writes back the same types.
export const encode = v => {
  if (v instanceof Timestamp) return { __t: 'ts', s: v.seconds, n: v.nanoseconds }
  if (v instanceof GeoPoint) return { __t: 'geo', lat: v.latitude, lng: v.longitude }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { __t: 'bytes', b64: Buffer.from(v).toString('base64') }
  if (v && typeof v === 'object' && typeof v.path === 'string' && typeof v.collection === 'function') return { __t: 'ref', path: v.path }
  if (Array.isArray(v)) return v.map(encode)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]))
  return v
}
export const decode = (v, db) => {
  if (Array.isArray(v)) return v.map(x => decode(x, db))
  if (v && typeof v === 'object') {
    if (v.__t === 'ts') return new Timestamp(v.s, v.n)
    if (v.__t === 'geo') return new GeoPoint(v.lat, v.lng)
    if (v.__t === 'bytes') return Buffer.from(v.b64, 'base64')
    if (v.__t === 'ref') return db.doc(v.path)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x, db)]))
  }
  return v
}

// Writes [{ref, data}] from a backup in batches of 400.
export const writeDocs = async (db, docs) => {
  for (let i = 0; i < docs.length; i += 400) {
    const b = db.batch()
    for (const d of docs.slice(i, i + 400)) b.set(db.doc(d.path), decode(d.data, db))
    await b.commit()
  }
}

// Reads a backup folder: {collection: [{path, data}]}.
export const readBackup = dir => {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  const out = {}
  for (const c of m.collections) out[c] = JSON.parse(readFileSync(join(dir, `${c}.json`), 'utf8'))
  return { manifest: m, docs: out }
}
