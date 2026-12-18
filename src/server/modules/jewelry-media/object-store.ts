// The read-only object-store contract of native media delivery.
//
// A store reads the bytes of one already-validated stored file name and
// answers one of three results. It never writes, deletes or lists, and it
// never throws: a refusal or any failure is `failed`. A result carries no
// error, message, path, key or bucket, so nothing about storage can reach a
// response or a log through it.
//
// `missing` is only the store's own "no such object" answer (ENOENT).
// Everything else, including an unsafe name or a
// refused symlink, is `failed`.

import type { MediaFilename } from './delivery-rules'

export type MediaObjectResult =
  | { readonly kind: 'found'; readonly bytes: Uint8Array }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed' }

export interface MediaObjectStore {
  read(filename: MediaFilename): Promise<MediaObjectResult>
}

export const OBJECT_MISSING: MediaObjectResult = Object.freeze({ kind: 'missing' })
export const OBJECT_FAILED: MediaObjectResult = Object.freeze({ kind: 'failed' })
