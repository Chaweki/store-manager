// The file custody rules (src/cms/file-custody.ts): credential files and the external
// generation file. The rules are checked on synthetic file statuses for every owner and mode case, and on real files
// for what only the kernel decides (a final symbolic link answers ELOOP through O_NOFOLLOW; a directory is not a file).
// The directories above a real temporary file are replaced by root-owned 0755 ones: the system's temporary directory
// is world-writable by design, which the rules refuse, and is not what these tests are about.
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  ancestorsOf, directoryProblem, fileProblem, nodeCustodyFs, pathProblem, readGuarded,
  type CustodyFs, type FileStatus, type ProcessIdentity,
} from './file-custody'

const SERVICE: ProcessIdentity = { uid: 1101, gid: 1101 }
const OPERATOR = 1200

function status(kind: 'file' | 'directory' | 'link', mode: number, uid: number, size = 10): FileStatus {
  return { mode, uid, gid: uid, size, isFile: () => kind === 'file', isDirectory: () => kind === 'directory', isSymbolicLink: () => kind === 'link' }
}

describe('credential files: private to the service or root', () => {
  it('accepts 0400 and 0600 owned by the service or by root', () => {
    for (const mode of [0o100400, 0o100600]) {
      expect(fileProblem('credential', status('file', mode, SERVICE.uid), SERVICE)).toBeNull()
      expect(fileProblem('credential', status('file', mode, 0), SERVICE)).toBeNull()
    }
  })

  it('refuses another owner, any group or other bit, a link and anything not a regular file', () => {
    expect(fileProblem('credential', status('file', 0o100400, OPERATOR), SERVICE)).toBe('owned by another account (only this service or root may own it)')
    for (const mode of [0o100440, 0o100404, 0o100640, 0o100644, 0o100420, 0o100402, 0o100410, 0o100401, 0o100777]) {
      expect(fileProblem('credential', status('file', mode, SERVICE.uid), SERVICE), mode.toString(8)).toBe('readable or writable by group or others')
    }
    expect(fileProblem('credential', status('link', 0o120777, SERVICE.uid), SERVICE)).toBe('a symbolic link (refused)')
    expect(fileProblem('credential', status('directory', 0o40700, SERVICE.uid), SERVICE)).toBe('not a regular file')
  })

  it('accepts directories above it that the service or root owns and nobody else can write', () => {
    expect(directoryProblem('credential', status('directory', 0o40700, SERVICE.uid), SERVICE)).toBeNull()
    expect(directoryProblem('credential', status('directory', 0o40755, 0), SERVICE)).toBeNull()
    expect(directoryProblem('credential', status('directory', 0o40755, OPERATOR), SERVICE)).toBe('in a directory owned by another account')
    expect(directoryProblem('credential', status('directory', 0o40775, 0), SERVICE)).toBe('in a directory that group or others can change')
    expect(directoryProblem('credential', status('directory', 0o41777, 0), SERVICE)).toBe('in a directory that group or others can change')
    expect(directoryProblem('credential', status('link', 0o120777, 0), SERVICE)).toBe('in a path with a symbolic link')
    expect(directoryProblem('credential', status('file', 0o100644, 0), SERVICE)).toBe('in a path through something that is not a directory')
  })
})

describe('the generation file: readable by the service, changeable by another account only', () => {
  it('accepts a file of the operator or root that group and others cannot write', () => {
    for (const mode of [0o100444, 0o100644, 0o100600, 0o100400]) {
      expect(fileProblem('generation', status('file', mode, OPERATOR), SERVICE)).toBeNull()
      expect(fileProblem('generation', status('file', mode, 0), SERVICE)).toBeNull()
    }
  })

  it('refuses a file the service owns (it could chmod it), any group or other write bit, a link and a non-file', () => {
    expect(fileProblem('generation', status('file', 0o100444, SERVICE.uid), SERVICE)).toBe('owned by this service, which could change it')
    for (const mode of [0o100664, 0o100646, 0o100666, 0o100624, 0o100602]) {
      expect(fileProblem('generation', status('file', mode, OPERATOR), SERVICE), mode.toString(8)).toBe('writable by group or others')
    }
    expect(fileProblem('generation', status('link', 0o120777, OPERATOR), SERVICE)).toBe('a symbolic link (refused)')
    expect(fileProblem('generation', status('directory', 0o40755, OPERATOR), SERVICE)).toBe('not a regular file')
  })

  it('refuses a directory above it that the service owns or group or others can write (it could replace the file)', () => {
    expect(directoryProblem('generation', status('directory', 0o40755, OPERATOR), SERVICE)).toBeNull()
    expect(directoryProblem('generation', status('directory', 0o40755, 0), SERVICE)).toBeNull()
    expect(directoryProblem('generation', status('directory', 0o40755, SERVICE.uid), SERVICE)).toBe('in a directory this service owns, where it could replace the file')
    expect(directoryProblem('generation', status('directory', 0o40775, OPERATOR), SERVICE)).toBe('in a directory that group or others can change')
    expect(directoryProblem('generation', status('directory', 0o41777, 0), SERVICE)).toBe('in a directory that group or others can change')
    expect(directoryProblem('generation', status('link', 0o120777, 0), SERVICE)).toBe('in a path with a symbolic link')
  })
})

describe.skipIf(process.platform === 'win32')('paths (POSIX)', () => {
  it('requires an absolute path in normal form', () => {
    expect(pathProblem('/run/djs/generation')).toBeNull()
    for (const bad of ['', 'run/djs/generation', './generation', '/run/djs/../djs/generation', '/run//djs/generation', '/run/djs/generation/', '/run/./djs']) {
      expect(pathProblem(bad), bad).toBe('not a normalized absolute path')
    }
  })

  it('lists every directory above a file from the root down', () => {
    expect(ancestorsOf('/srv/djs/credentials/writer/TOKEN')).toEqual(['/', '/srv', '/srv/djs', '/srv/djs/credentials', '/srv/djs/credentials/writer'])
    expect(ancestorsOf('/generation')).toEqual(['/'])
  })
})

describe.skipIf(process.platform === 'win32')('reading through one no-follow descriptor (synthetic file system)', () => {
  /** A file system of fixed statuses: directories by path, one file's status and text. */
  function fakeFs(directories: Record<string, FileStatus>, file: { status: FileStatus; text: string } | 'ELOOP' | 'ENOENT'): CustodyFs & { opened: string[] } {
    const opened: string[] = []
    return {
      opened,
      lstat: (target) => {
        const found = directories[target]
        if (!found) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return found
      },
      open: (target) => {
        opened.push(target)
        if (typeof file === 'string') throw Object.assign(new Error(file), { code: file })
        return 7
      },
      fstat: () => (typeof file === 'string' ? status('file', 0, 0) : file.status),
      read: (_descriptor, buffer, offset, length) => {
        if (typeof file === 'string') return 0
        const bytes = Buffer.from(file.text, 'utf8')
        const already = offset
        const count = Math.max(0, Math.min(length, bytes.length - already))
        bytes.copy(buffer, offset, already, already + count)
        return count
      },
      close: () => undefined,
    }
  }
  const clean = { '/': status('directory', 0o40755, 0), '/srv': status('directory', 0o40755, 0), '/srv/djs': status('directory', 0o40755, OPERATOR) }

  it('reads a file whose path and status hold its role\'s rules', () => {
    const fs = fakeFs(clean, { status: status('file', 0o100444, OPERATOR, 2), text: '7\n' })
    const read = readGuarded('generation', '/srv/djs/generation', SERVICE, 64, fs)
    expect(read).toMatchObject({ text: '7\n' })
    expect(fs.opened).toEqual(['/srv/djs/generation'])
  })

  it('refuses before opening when a directory above breaks the rule', () => {
    const fs = fakeFs({ ...clean, '/srv/djs': status('directory', 0o40755, SERVICE.uid) }, { status: status('file', 0o100444, OPERATOR, 2), text: '7\n' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, fs)).toEqual({ problem: 'in a directory this service owns, where it could replace the file' })
    expect(fs.opened).toEqual([])
    const linked = fakeFs({ ...clean, '/srv': status('link', 0o120777, 0) }, { status: status('file', 0o100444, OPERATOR, 2), text: '7\n' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, linked)).toEqual({ problem: 'in a path with a symbolic link' })
    const missing = fakeFs({ '/': clean['/'] }, { status: status('file', 0o100444, OPERATOR, 2), text: '7\n' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, missing)).toEqual({ problem: 'in a path that cannot be read' })
  })

  it('answers a final symbolic link (ELOOP) and a missing file with fixed reasons', () => {
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, fakeFs(clean, 'ELOOP'))).toEqual({ problem: 'a symbolic link (refused)' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, fakeFs(clean, 'ENOENT'))).toEqual({ problem: 'missing or unreadable' })
  })

  it('refuses the file\'s own status, an oversized file and text that is not UTF-8', () => {
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, fakeFs(clean, { status: status('file', 0o100666, OPERATOR, 2), text: '7\n' }))).toEqual({ problem: 'writable by group or others' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 4, fakeFs(clean, { status: status('file', 0o100444, OPERATOR, 2), text: '123456' }))).toEqual({ problem: 'larger than this file can be' })
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 4, fakeFs(clean, { status: status('file', 0o100444, OPERATOR, 9), text: '1' }))).toEqual({ problem: 'larger than this file can be' })
    const invalid = fakeFs(clean, { status: status('file', 0o100444, OPERATOR, 2), text: '' })
    invalid.read = (_descriptor, buffer, offset) => { if (offset > 0) return 0; buffer[0] = 0xff; buffer[1] = 0xfe; return 2 }
    expect(readGuarded('generation', '/srv/djs/generation', SERVICE, 64, invalid)).toEqual({ problem: 'not UTF-8 text' })
  })

  it('never names the path, an account or a value in a reason', () => {
    const fs = fakeFs({ ...clean, '/srv/djs': status('directory', 0o40777, OPERATOR) }, { status: status('file', 0o100444, OPERATOR, 2), text: 'secret-value' })
    const read = readGuarded('credential', '/srv/djs/secret-name', SERVICE, 64, fs)
    expect(JSON.stringify(read)).not.toMatch(/srv|secret|1101|1200/)
  })
})

/**
 * POSIX ownership and permission bits have no Windows equivalent: NTFS uses access lists, and Node reports no file owner
 * and no process uid there (process.geteuid is undefined). These real-file checks therefore run on Linux and macOS (CI
 * runs them on Linux) and are skipped on Windows, where the synthetic statuses above still check every rule.
 */
const POSIX_FILES = process.platform !== 'win32' && typeof process.geteuid === 'function' && typeof process.getegid === 'function'

describe.skipIf(!POSIX_FILES)('reading real files (the kernel decides)', () => {
  const directory = path.join(tmpdir(), `custody-test-${randomUUID()}`)
  // Read when the suite runs, never while it is collected: on Windows the suite is skipped and these functions are absent.
  let me: ProcessIdentity
  // The directories above are replaced by root-owned 0755 ones (see the header); the file itself is real.
  const realFile: CustodyFs = { ...nodeCustodyFs, lstat: () => status('directory', 0o40755, 0) }

  beforeAll(() => {
    me = { uid: process.geteuid!(), gid: process.getegid!() }
    mkdirSync(directory, { recursive: true })
    writeFileSync(path.join(directory, 'TOKEN'), 'a1'.repeat(32), { mode: 0o600 })
    chmodSync(path.join(directory, 'TOKEN'), 0o600)
    writeFileSync(path.join(directory, 'OPEN'), 'value', { mode: 0o644 })
    chmodSync(path.join(directory, 'OPEN'), 0o644)
    symlinkSync(path.join(directory, 'TOKEN'), path.join(directory, 'LINK'))
    mkdirSync(path.join(directory, 'DIR'))
  })
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  it('reads a private file of this account', () => {
    expect(readGuarded('credential', path.join(directory, 'TOKEN'), me, 1024, realFile)).toMatchObject({ text: 'a1'.repeat(32) })
  })

  it('refuses a group- or other-readable file, a final symbolic link (O_NOFOLLOW) and a directory', () => {
    expect(readGuarded('credential', path.join(directory, 'OPEN'), me, 1024, realFile)).toEqual({ problem: 'readable or writable by group or others' })
    expect(readGuarded('credential', path.join(directory, 'LINK'), me, 1024, realFile)).toEqual({ problem: 'a symbolic link (refused)' })
    expect(readGuarded('credential', path.join(directory, 'DIR'), me, 1024, realFile)).toEqual({ problem: 'not a regular file' })
    expect(readGuarded('credential', path.join(directory, 'MISSING'), me, 1024, realFile)).toEqual({ problem: 'missing or unreadable' })
  })

  it('refuses this account\'s own file as a generation file', () => {
    expect(readGuarded('generation', path.join(directory, 'TOKEN'), me, 1024, realFile)).toEqual({ problem: 'owned by this service, which could change it' })
  })
})
