// The local store's two defences that a host without symlink privileges cannot exercise:
// the "regular file only" check on the checked path, and the device-and-inode check on the
// opened file. `node:fs/promises` is replaced by the real module with `lstat` and `open` wrapped,
// so one call can be made to answer what a symbolic link, a device or a swapped file would
// answer. Everything else is real: a temporary directory with a real photo file.
//
// Each test is built to fail when its check is removed: the faked answers keep every OTHER check
// satisfied (a faked `lstat` reports the real file's device and inode; a faked handle answers
// `readFile` with bytes), so only the check under test stands between the request and the bytes.
// A mutation run, removing each check in turn, showed this.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({ lstat: undefined as unknown, open: undefined as unknown }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const lstat = vi.fn(actual.lstat)
  const open = vi.fn(actual.open)
  fs.lstat = lstat
  fs.open = open
  return { ...actual, default: { ...actual, lstat, open }, lstat, open }
})

import type { MediaFilename } from './delivery-rules'
import { createLocalMediaObjectStore } from './local-object-store'

type Lstat = typeof import('node:fs/promises').lstat
type Open = typeof import('node:fs/promises').open
const lstatMock = () => fs.lstat as ReturnType<typeof vi.fn<Lstat>>
const openMock = () => fs.open as ReturnType<typeof vi.fn<Open>>

let root: string
const bytes = new Uint8Array([0xff, 0xd8, 1, 2, 3])
const name = 'photo.jpg' as MediaFilename

/** The real stats of the real file, with some answers replaced. */
async function realStats(): Promise<BigIntStats> {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return actual.lstat(path.join(root, name), { bigint: true })
}
function stats(base: BigIntStats, patch: { isFile?: boolean; isSymbolicLink?: boolean; dev?: bigint; ino?: bigint }): BigIntStats {
  return Object.assign(Object.create(Object.getPrototypeOf(base) as object) as BigIntStats, base, {
    isFile: () => patch.isFile ?? base.isFile(),
    isSymbolicLink: () => patch.isSymbolicLink ?? base.isSymbolicLink(),
    dev: patch.dev ?? base.dev,
    ino: patch.ino ?? base.ino,
  })
}
/** A file handle whose `stat` answers `opened` and whose `readFile` would hand over bytes. */
function handle(opened: BigIntStats) {
  return { stat: vi.fn(async () => opened), readFile: vi.fn(async () => Buffer.from(bytes)), close: vi.fn(async () => undefined) }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'test06-local-checks-'))
  await writeFile(path.join(root, name), bytes)
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  lstatMock().mockClear()
  openMock().mockClear()
})

describe('local object store: the checks a host without symlink privileges cannot reach', () => {
  it('control: the real file is read through the wrapped functions', async () => {
    const result = await createLocalMediaObjectStore({ root }).read(name)
    expect(result.kind === 'found' && [...result.bytes]).toEqual([...bytes])
    expect(lstatMock()).toHaveBeenCalledOnce()
    expect(openMock()).toHaveBeenCalledOnce()
  })

  it('refuses a checked path that is a symbolic link, without opening it', async () => {
    const real = await realStats()
    lstatMock().mockResolvedValueOnce(stats(real, { isFile: false, isSymbolicLink: true }) as never)
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
    expect(openMock()).not.toHaveBeenCalled()
  })

  it('refuses a checked path that is not a regular file (a device, a FIFO, a directory), without opening it', async () => {
    const real = await realStats()
    lstatMock().mockResolvedValueOnce(stats(real, { isFile: false, isSymbolicLink: false }) as never)
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
    expect(openMock()).not.toHaveBeenCalled()
  })

  for (const [label, patch] of [['another inode', { ino: 1n }], ['another device', { dev: 1n }], ['both', { dev: 1n, ino: 1n }]] as const) {
    it(`refuses a file swapped between the check and the open (${label}), without reading it`, async () => {
      const real = await realStats()
      const swapped = handle(stats(real, { ino: patch.ino === undefined ? undefined : real.ino + patch.ino, dev: patch.dev === undefined ? undefined : real.dev + patch.dev }))
      openMock().mockResolvedValueOnce(swapped as never)
      expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
      expect(swapped.readFile).not.toHaveBeenCalled()
      expect(swapped.close).toHaveBeenCalledOnce()
    })
  }

  it('refuses an opened file that is not a regular file, without reading it', async () => {
    const real = await realStats()
    const opened = handle(stats(real, { isFile: false }))
    openMock().mockResolvedValueOnce(opened as never)
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
    expect(opened.readFile).not.toHaveBeenCalled()
    expect(opened.close).toHaveBeenCalledOnce()
  })

  it('control for the swap check: a faked handle with the checked device and inode is read', async () => {
    const real = await realStats()
    const same = handle(stats(real, {}))
    openMock().mockResolvedValueOnce(same as never)
    const result = await createLocalMediaObjectStore({ root }).read(name)
    expect(result.kind === 'found' && [...result.bytes]).toEqual([...bytes])
    expect(same.close).toHaveBeenCalledOnce()
  })

  it('answers missing when the file disappears between the check and the open, failed for another open error', async () => {
    openMock().mockRejectedValueOnce(Object.assign(new Error(`ENOENT: no such file or directory, open '${root}'`), { code: 'ENOENT' }))
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'missing' })
    openMock().mockRejectedValueOnce(Object.assign(new Error(`ELOOP: too many symbolic links, open '${root}'`), { code: 'ELOOP' }))
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
    lstatMock().mockRejectedValueOnce(Object.assign(new Error(`EACCES: permission denied, lstat '${root}'`), { code: 'EACCES' }))
    expect(await createLocalMediaObjectStore({ root }).read(name)).toStrictEqual({ kind: 'failed' })
  })
})
