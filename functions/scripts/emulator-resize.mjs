// Uploads test images to the Storage emulator and checks the 200x200 copies.
// Run through `npm run test:emulator` (Storage + Functions emulators, project
// demo-pump-track). Touches no real project.
import { initializeApp } from 'firebase-admin/app'
import { getStorage } from 'firebase-admin/storage'
import sharp from 'sharp'

if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  console.error('Run this through emulators:exec.')
  process.exit(1)
}
initializeApp({ projectId: 'demo-pump-track', storageBucket: 'demo-pump-track.appspot.com' })
const bucket = getStorage().bucket()

const uploads = {
  'PumpTrack-logos_white.png': [await sharp({ create: { width: 900, height: 600, channels: 4, background: '#fff8' } }).png().toBuffer(), 'image/png'],
  'users/test-uid/avatar': [await sharp({ create: { width: 640, height: 640, channels: 3, background: '#468' } }).jpeg().toBuffer(), 'image/jpeg'],
  'notes/readme.txt': [Buffer.from('not an image'), 'text/plain'],
}
const expected = {
  'PumpTrack-logos_white_200x200.jpeg': [200, 133],
  'users/test-uid/avatar_200x200': [200, 200],
}
for (const [name, [buf, contentType]] of Object.entries(uploads)) {
  await bucket.file(name).save(buf, { contentType, resumable: false })
}
console.log('Uploaded', Object.keys(uploads))

const deadline = Date.now() + 60_000
let missing = Object.keys(expected)
while (missing.length && Date.now() < deadline) {
  await new Promise(r => setTimeout(r, 1000))
  const found = await Promise.all(missing.map(p => bucket.file(p).exists().then(([e]) => e)))
  missing = missing.filter((_, i) => !found[i])
}
if (missing.length) {
  console.error('Missing after 60 s:', missing)
  process.exit(1)
}

let ok = true
for (const [p, [w, h]] of Object.entries(expected)) {
  const [buf] = await bucket.file(p).download()
  const [meta] = await bucket.file(p).getMetadata()
  const info = await sharp(buf).metadata()
  const good = info.format === 'jpeg' && info.width === w && info.height === h &&
    meta.contentType === 'image/jpeg' && meta.metadata?.resizedImage === 'true'
  ok &&= good
  console.log(`${good ? 'OK  ' : 'FAIL'} ${p}  ${info.format} ${info.width}x${info.height}  ${meta.contentType}  resizedImage=${meta.metadata?.resizedImage}`)
}

await new Promise(r => setTimeout(r, 3000))
const [files] = await bucket.getFiles()
const names = files.map(f => f.name).sort()
console.log('Bucket contents:', names)
const extra = names.filter(n => !(n in uploads) && !(n in expected))
if (extra.length) {
  console.error('Unexpected objects:', extra)
  ok = false
}
process.exit(ok ? 0 : 1)
