import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { resizeBuffer, resizedMetadata, resizedPath, skipReason } from './resizeImages'

const img = (name: string, extra: object = {}) => ({ name, bucket: 'b', contentType: 'image/png', ...extra })

test('resizedPath follows the extension naming rule', () => {
  assert.equal(resizedPath('PumpTrack-logos_white.png', '200x200'), 'PumpTrack-logos_white_200x200.jpeg')
  assert.equal(resizedPath('users/u1/avatar', '200x200'), 'users/u1/avatar_200x200')
  assert.equal(resizedPath('a/b.heic', '200x200'), 'a/b.heic_200x200')
})

test('skipReason matches the extension filters', () => {
  assert.equal(skipReason(img('any/path/x.png')), null)
  assert.match(skipReason(img('x.txt', { contentType: 'text/plain' }))!, /not an image/)
  assert.match(skipReason(img('x.svg', { contentType: 'image/svg+xml' }))!, /unsupported/)
  assert.match(skipReason(img('x.png', { contentEncoding: 'gzip' }))!, /gzip/)
  assert.match(skipReason(img('x_200x200.jpeg', { metadata: { resizedImage: 'true' } }))!, /already/)
})

test('resizedMetadata sets jpeg, keeps cache header, regenerates the token', () => {
  const m = resizedMetadata('x_200x200.jpeg', img('x.png', { cacheControl: 'max-age=60', metadata: { firebaseStorageDownloadTokens: 't' } }))
  assert.equal(m.contentType, 'image/jpeg')
  assert.equal(m.cacheControl, 'max-age=60')
  assert.equal(m.metadata.resizedImage, 'true')
  assert.match(m.metadata.firebaseStorageDownloadTokens, /^[0-9a-f-]{36}$/)
})

test('resizeBuffer fits inside 200x200 and never enlarges', async () => {
  const big = await sharp({ create: { width: 900, height: 600, channels: 4, background: '#fff8' } }).png().toBuffer()
  const out = await sharp(await resizeBuffer(big, '200x200')).metadata()
  assert.deepEqual([out.format, out.width, out.height], ['jpeg', 200, 133])
  const small = await sharp({ create: { width: 50, height: 80, channels: 3, background: '#333' } }).png().toBuffer()
  const out2 = await sharp(await resizeBuffer(small, '200x200')).metadata()
  assert.deepEqual([out2.width, out2.height], [50, 80])
})
