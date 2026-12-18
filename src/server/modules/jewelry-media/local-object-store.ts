// The local object store: reads one stored file from an injected directory.
//
// The equivalent of the local branch of `readMediaObject` (src/cms/media-storage.ts,
// read-only reference): `readFile(<cwd>/media/<filename>)`. Here the directory
// is injected (the caller resolves it; this module reads no environment and
// no working directory). Read only: no write, delete, list or permission change.
// Since the switch to native delivery the route uses it (src/cms/native-media-delivery.ts).
//
// Refused before any file-system call (result `failed`):
// - a name that is not a safe media file name (delivery-rules.ts: no
//   separator, drive, stream, NUL, space, non-ASCII or '..');
// - on every platform, the names Windows maps to something else than a file
//   of the directory: a device name (CON, PRN, AUX, NUL, COM0-9, LPT0-9, with
//   or without an extension, any case) and a name ending in '.' (Windows drops
//   the dot). The route served these names; refusing them is a documented
//   difference.
// Refused after looking (result `failed`): a name whose resolved path is not
// directly inside the directory's real path; anything that is not a regular
// file (a directory, a device, a FIFO, and every symbolic link or junction,
// wherever it points); a file replaced between the check and the open (the
// opened file's device and inode must be the checked ones; on POSIX the open
// also refuses a final symbolic link with O_NOFOLLOW).
// Missing (result `missing`): ENOENT for the file. A missing or unreadable
// directory is `failed`.
//
// Difference from the route, deliberately: the route classifies a storage
// error by `error.name ?? error.code`. A Node file-system error is named
// 'Error', so its code ENOENT is never looked at and a missing local file is
// answered 503. This store answers `missing` (the route's evident intent);
// the response builder maps it to 404.
// The integration test records the route's 503 next to this 404.
//
// Nothing is logged and no error leaves this module: Payload 3.90.2's own file
// endpoint logs the absolute media directory path for a name that is not on
// disk; a result here carries no path, name or message.

import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'

import { NativeOperationError } from '../../security/native-error'
import { isSafeMediaFilename, type MediaFilename } from './delivery-rules'
import { OBJECT_FAILED, OBJECT_MISSING, type MediaObjectResult, type MediaObjectStore } from './object-store'

export const LOCAL_STORE_OPERATION = 'media.local-store'

const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i

/** The local store's name rule: the route's rule, and no name Windows would read as something else. */
export function isLocalStoreName(value: unknown): value is MediaFilename {
  return isSafeMediaFilename(value) && !WINDOWS_DEVICE.test(value) && !value.endsWith('.')
}

const codeOf = (error: unknown) => (typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined)

/**
 * A read-only store over `root`, an absolute directory path. The path is kept
 * in this closure only: the store object has no property that holds it.
 */
export function createLocalMediaObjectStore(config: { readonly root: string }): MediaObjectStore {
  const root = typeof config === 'object' && config !== null ? config.root : undefined
  if (typeof root !== 'string' || root.length === 0 || root.includes('\0') || !path.isAbsolute(root)) throw new NativeOperationError(LOCAL_STORE_OPERATION, 'unavailable')
  const directory = path.resolve(root)

  async function read(filename: MediaFilename): Promise<MediaObjectResult> {
    if (!isLocalStoreName(filename)) return OBJECT_FAILED
    let base: string
    try { base = await realpath(directory) } catch { return OBJECT_FAILED }
    const target = path.join(base, filename)
    if (path.dirname(target) !== base || path.basename(target) !== filename) return OBJECT_FAILED
    let checked
    try {
      checked = await lstat(target, { bigint: true })
    } catch (error) {
      return codeOf(error) === 'ENOENT' ? OBJECT_MISSING : OBJECT_FAILED
    }
    if (!checked.isFile()) return OBJECT_FAILED
    let handle
    try {
      handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    } catch (error) {
      return codeOf(error) === 'ENOENT' ? OBJECT_MISSING : OBJECT_FAILED
    }
    try {
      const opened = await handle.stat({ bigint: true })
      if (!opened.isFile() || opened.dev !== checked.dev || opened.ino !== checked.ino) return OBJECT_FAILED
      const bytes = await handle.readFile()
      return Object.freeze({ kind: 'found', bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
    } catch {
      return OBJECT_FAILED
    } finally {
      await handle.close().catch(() => undefined)
    }
  }

  return Object.freeze({ read })
}
