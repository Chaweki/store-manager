// Where product photos are stored: files on the local disk (DJS_MEDIA_STORAGE=local), in DJS_MEDIA_LOCAL_DIRECTORY or
// <cwd>/media. The Manager stores, checks, lists, reads and deletes them itself through the functions below; which file
// may be read publicly is decided by the database (only a published product's photos), never by this module.
import path from 'node:path'

import { runtimeSettings } from './credential-store'

type Storage = { mode: 'local' }

/** The media storage configuration. Only local storage exists; anything else is refused. */
export function mediaStorage(env: Record<string, string | undefined> = runtimeSettings()): Storage {
  if (env.DJS_MEDIA_STORAGE !== 'local') throw new Error('DJS_MEDIA_STORAGE must be local')
  return { mode: 'local' }
}

/**
 * Where local media storage keeps its files: DJS_MEDIA_LOCAL_DIRECTORY when set (an absolute, normalized path), else
 * <cwd>/media. Development keeps its photos outside the checkout (scripts/setup.ts sets it to the data home).
 */
export function localMediaDirectory(env: Record<string, string | undefined> = runtimeSettings()): string {
  const directory = env.DJS_MEDIA_LOCAL_DIRECTORY
  if (directory === undefined || directory === '') return path.resolve(process.cwd(), 'media')
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory) throw new Error('DJS_MEDIA_LOCAL_DIRECTORY must be an absolute, normalized path')
  return directory
}

/** Every stored file name, for the read-only orphan report. */
export async function listMediaObjects(): Promise<string[]> {
  mediaStorage()
  const { readdir } = await import('node:fs/promises')
  return readdir(localMediaDirectory()).catch(() => [])
}

/** False only when storage answers that the file is not there; any other failure throws. */
export async function mediaObjectExists(filename: string): Promise<boolean> {
  mediaStorage()
  try {
    const { access } = await import('node:fs/promises')
    await access(path.join(localMediaDirectory(), filename))
    return true
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Stores an upload's file: the directory created when missing, then the file at <directory>/<filename>. The caller
 * (src/server/modules/jewelry-media/photo-create.ts) has checked the name and reserved it in the database.
 */
export async function writeMediaObject(filename: string, data: Uint8Array, contentType: string): Promise<void> {
  void contentType
  mediaStorage()
  const { mkdir, writeFile } = await import('node:fs/promises')
  const directory = localMediaDirectory()
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, filename), data)
}

/** Removes a stored file. A file already gone is success, so a retry always works; a failure throws. */
export async function removeMediaObject(filename: string): Promise<'deleted' | 'absent'> {
  mediaStorage()
  const { rm } = await import('node:fs/promises')
  await rm(path.join(localMediaDirectory(), filename), { force: true })
  return 'deleted'
}

export async function readMediaObject(filename: string): Promise<Uint8Array> {
  mediaStorage()
  const { readFile } = await import('node:fs/promises')
  return readFile(path.join(localMediaDirectory(), filename))
}
