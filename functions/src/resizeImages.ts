/*
 * Ported from the Firebase "Resize Images" extension, version 0.1.39
 * (github.com/firebase/extensions, storage-resize-images), which is
 * Copyright 2019 Google LLC and licensed under the Apache License 2.0
 * (https://www.apache.org/licenses/LICENSE-2.0).
 *
 * Firebase shuts Extensions down on 2027-03-31. This replaces the installed
 * extension with the same behavior for the settings in
 * extensions/storage-resize-images.env. Dropped: the Eventarc `complete`
 * event (nothing in this repo listens to it), the failed-images path (unset),
 * and the install-time backfill (it already ran in 2023).
 */

import { randomUUID } from 'crypto'
import { getStorage } from 'firebase-admin/storage'
import * as functions from 'firebase-functions/v1'
import * as path from 'path'
import sharp from 'sharp'

// The extension's settings, from extensions/storage-resize-images.env.
export const config = {
  region: 'us-east4',
  memory: '512MB' as const,
  imageSizes: ['200x200'],
  imageType: 'jpeg',
  animated: true,
  makePublic: true,
  // INCLUDE_PATH_LIST, EXCLUDE_PATH_LIST, RESIZED_IMAGES_PATH, and
  // CACHE_CONTROL_HEADER are unset: every path, same folder, original's cache
  // header. DELETE_ORIGINAL_FILE=false.
}

// Same lists as the extension's resize-image.ts.
export const supportedContentTypes = [
  'image/jpg',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'image/webp',
  'image/gif',
  'image/avif',
]

const supportedImageContentTypeMap: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  tif: 'image/tif',
  tiff: 'image/tiff',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  jfif: 'image/jpeg',
}

const supportedExtensions = Object.keys(supportedImageContentTypeMap).map(
  type => `.${type}`
)

export interface StorageObjectLike {
  name: string
  bucket: string
  contentType?: string
  contentEncoding?: string
  contentDisposition?: string
  contentLanguage?: string
  cacheControl?: string
  metadata?: Record<string, string>
}

/** Returns the reason an object is skipped, or null if it should be resized. */
export function skipReason(object: StorageObjectLike): string | null {
  const { contentType } = object
  if (!contentType) return 'no content type'
  if (!contentType.startsWith('image/')) return `not an image (${contentType})`
  if (object.contentEncoding === 'gzip') return 'gzip encoded'
  if (!supportedContentTypes.includes(contentType)) {
    return `unsupported type ${contentType}`
  }
  if (object.metadata?.resizedImage === 'true') return 'already a resized image'
  if (object.metadata?.resizeFailed) return 'an earlier resize failed'
  return null
}

/**
 * The output path, by the extension's rule: a known image extension is
 * swapped for the output format (logo.png -> logo_200x200.jpeg); any other
 * name keeps its full name plus the size (avatar -> avatar_200x200).
 */
export function resizedPath(objectName: string, size: string): string {
  const { ext, dir, name } = path.posix.parse(objectName)
  const fileName = supportedExtensions.includes(ext.toLowerCase())
    ? `${name}_${size}${ext ? `.${config.imageType}` : ext}`
    : `${name}${ext}_${size}`
  return path.posix.normalize(path.posix.join(dir, fileName))
}

/** Upload metadata for a resized copy, as the extension builds it. */
export function resizedMetadata(fileName: string, original: StorageObjectLike) {
  const contentDisposition = original.contentDisposition
    ? original.contentDisposition.replace(
        /(filename\*=utf-8''[^;\s]+)/,
        `filename*=utf-8''${fileName}`
      )
    : ''
  const metadata: Record<string, string> = {
    ...(original.metadata ?? {}),
    resizedImage: 'true',
  }
  // 0.1.39 always gives the copy its own download token.
  if (metadata.firebaseStorageDownloadTokens) {
    metadata.firebaseStorageDownloadTokens = randomUUID()
  }
  return {
    contentDisposition,
    contentEncoding: original.contentEncoding,
    contentLanguage: original.contentLanguage,
    contentType: supportedImageContentTypeMap[config.imageType],
    cacheControl: original.cacheControl,
    metadata,
  }
}

/** Fit inside the box without enlarging, honor EXIF rotation, convert to JPEG. */
export async function resizeBuffer(input: Buffer, size: string): Promise<Buffer> {
  const [width, height] = size.split(/[x,]/).map(n => parseInt(n, 10))
  // The extension passes failOnError: false. sharp 0.35 dropped that name;
  // failOn: 'none' is its replacement.
  const resized = await sharp(input, { failOn: 'none', animated: config.animated })
    .rotate()
    .resize(width, height, { fit: 'inside', withoutEnlargement: true })
    .toBuffer()
  return sharp(resized).jpeg({}).toBuffer()
}

export async function handleUpload(object: StorageObjectLike): Promise<boolean> {
  const reason = skipReason(object)
  if (reason) {
    functions.logger.debug(`Skipping ${object.name}: ${reason}`)
    return true
  }

  const bucket = getStorage().bucket(object.bucket)
  const [original] = await bucket.file(object.name).download()

  const results = await Promise.allSettled(
    config.imageSizes.map(async size => {
      const destination = resizedPath(object.name, size)
      const file = bucket.file(destination)
      await file.save(await resizeBuffer(original, size), {
        resumable: false,
        metadata: resizedMetadata(path.posix.basename(destination), object),
      })
      if (config.makePublic) await file.makePublic()
      return destination
    })
  )

  const failed = results.filter(
    (r): r is PromiseRejectedResult => r.status === 'rejected'
  )
  for (const r of failed) {
    functions.logger.error(`Resize failed for ${object.name}`, r.reason)
  }
  if (failed.length === 0) {
    functions.logger.info(`Resized ${object.name}`, {
      outputs: results.map(r => (r as PromiseFulfilledResult<string>).value),
    })
  }
  return failed.length === 0
}

// 1st gen like the extension, so the trigger has no bucket-region constraint.
// It watches the project's default bucket, which is IMG_BUCKET
// (workout-tracker-69161.appspot.com) in production.
export const generateResizedImage = functions
  .region(config.region)
  .runWith({ memory: config.memory })
  .storage.object()
  .onFinalize(async object => {
    await handleUpload(object as StorageObjectLike)
  })
