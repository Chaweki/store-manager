// The local object store on a temporary directory.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'

import { NativeOperationError } from '../../security/native-error'
import type { MediaFilename } from './delivery-rules'
import { createLocalMediaObjectStore, isLocalStoreName } from './local-object-store'

let outer: string
let root: string
const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const secret = new Uint8Array([83, 69, 67, 82, 69, 84])
const name = (value: string) => value as MediaFilename

/** Creates a symbolic link, or skips with the measured reason when this host does not allow it. */
async function link(target: string, at: string, type: 'file' | 'dir' | 'junction', context: TestContext): Promise<void> {
  try {
    await symlink(target, at, type)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'EPERM' || code === 'EACCES') context.skip(`NOT SHOWN on this host: creating a ${type} link failed with ${String(code)} (on Windows, file symbolic links need Developer Mode or an elevated process)`)
    throw error
  }
}

beforeAll(async () => {
  outer = await mkdtemp(path.join(os.tmpdir(), 'test06-local-store-'))
  root = path.join(outer, 'media')
  await mkdir(root)
  await writeFile(path.join(root, 'photo.jpg'), bytes)
  await writeFile(path.join(outer, 'secret.jpg'), secret)
  await writeFile(path.join(outer, 'package.json'), '{"name":"outside"}')
  await mkdir(path.join(root, 'folder.jpg'))
})

afterAll(async () => {
  await rm(outer, { recursive: true, force: true })
})

beforeEach(() => {
  vi.restoreAllMocks()
})

function silenceAndWatchConsole() {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}))
}

describe('local object store', () => {
  it('reads a stored file, and answers missing for a name that is not on disk', async () => {
    const store = createLocalMediaObjectStore({ root })
    const found = await store.read(name('photo.jpg'))
    expect(found.kind).toBe('found')
    expect(found.kind === 'found' && [...found.bytes]).toEqual([...bytes])
    expect(await store.read(name('absent.jpg'))).toStrictEqual({ kind: 'missing' })
  })

  it('refuses unsafe and Windows-aliased names without reading anything', async () => {
    const watched = silenceAndWatchConsole()
    const store = createLocalMediaObjectStore({ root })
    const refused = ['../secret.jpg', '..', '../package.json', 'a/b.jpg', 'a\\b.jpg', `${outer}${path.sep}secret.jpg`, '/etc/passwd', 'C:\\Windows\\win.ini', 'C:x', 'x\0.jpg', '',
      'nul', 'NUL.jpg', 'con.png', 'Aux', 'prn.webp', 'com1.jpg', 'LPT9.jpeg', 'photo.jpg.', 'photo.', 'é.jpg', ' photo.jpg', '.photo.jpg']
    for (const value of refused) {
      expect(isLocalStoreName(value), JSON.stringify(value)).toBe(false)
      expect(await store.read(name(value)), JSON.stringify(value)).toStrictEqual({ kind: 'failed' })
    }
    for (const value of ['photo.jpg', 'nul1.jpg', 'console.jpg', 'com10.jpg', 'a.b.c']) expect(isLocalStoreName(value), value).toBe(true)
    for (const value of [null, undefined, 7, ['photo.jpg']]) expect(await store.read(value as unknown as MediaFilename)).toStrictEqual({ kind: 'failed' })
    for (const spy of watched) expect(spy).not.toHaveBeenCalled()
  })

  it('refuses a directory and anything else that is not a regular file', async () => {
    const store = createLocalMediaObjectStore({ root })
    expect(await store.read(name('folder.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('refuses a symbolic link that leaves the directory', async (context) => {
    await link(path.join(outer, 'secret.jpg'), path.join(root, 'escape.jpg'), 'file', context)
    const store = createLocalMediaObjectStore({ root })
    expect(await store.read(name('escape.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('refuses a symbolic link even to a file inside the directory', async (context) => {
    await link(path.join(root, 'photo.jpg'), path.join(root, 'alias.jpg'), 'file', context)
    const store = createLocalMediaObjectStore({ root })
    expect(await store.read(name('alias.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('refuses a directory link (junction) named like a photo', async (context) => {
    await link(outer, path.join(root, 'tunnel.jpg'), process.platform === 'win32' ? 'junction' : 'dir', context)
    const store = createLocalMediaObjectStore({ root })
    expect(await store.read(name('tunnel.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('reads through a root that is itself reached by a link, and stays inside its real path', async (context) => {
    const linked = path.join(outer, 'linked-root')
    await link(root, linked, process.platform === 'win32' ? 'junction' : 'dir', context)
    const store = createLocalMediaObjectStore({ root: linked })
    expect((await store.read(name('photo.jpg'))).kind).toBe('found')
    expect(await store.read(name('../secret.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('answers failed, not missing, when the directory itself is missing', async () => {
    const store = createLocalMediaObjectStore({ root: path.join(outer, 'no-such-directory') })
    expect(await store.read(name('photo.jpg'))).toStrictEqual({ kind: 'failed' })
  })

  it('holds no path in the store or in any result, and refuses a root that is not an absolute path', async () => {
    const store = createLocalMediaObjectStore({ root })
    expect(Object.keys(store)).toEqual(['read'])
    expect(Object.isFrozen(store)).toBe(true)
    expect(JSON.stringify(store)).not.toContain(outer)
    for (const value of ['absent.jpg', 'folder.jpg', '../secret.jpg']) {
      const text = JSON.stringify(await store.read(name(value)))
      expect(text).not.toContain(outer)
      expect(text).not.toContain(value)
      expect(text).not.toMatch(/ENOENT|EISDIR|Error/)
    }
    for (const bad of ['media', './media', '', `${root}\0`, 7, null]) {
      let error: unknown
      try { createLocalMediaObjectStore({ root: bad as string }) } catch (caught) { error = caught }
      expect(error).toBeInstanceOf(NativeOperationError)
      expect((error as NativeOperationError).message).toBe('media.local-store: unavailable')
      expect(JSON.stringify(error)).not.toContain('media"')
    }
    expect(() => createLocalMediaObjectStore(null as unknown as { root: string })).toThrow('media.local-store: unavailable')
  })
})
