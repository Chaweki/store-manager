// The custody rules of files a process reads from outside it.
//
// Two kinds of file:
// - its credential files (<NAME>_FILE, src/cms/credential-files.ts): private to the service, owned by the service's own
//   OS identity or by root, with no permission bit for group or others;
// - the external generation file (DJS_V205_GENERATION_FILE, the restore fence's generation): readable by the service,
//   owned and writable by another identity only (the operator's), so that no service account can change the generation
//   it is fenced by.
//
// How a file is read: through a descriptor opened without following a final symbolic link (O_NOFOLLOW: a link answers
// ELOOP) and without waiting on a FIFO (O_NONBLOCK); every check is made on fstat of that same descriptor, so the file
// checked is the file read. Before that, every directory above the (absolute, normalized) path is lstat()ed from the
// root down: a symbolic link anywhere in the path is refused, and so is a directory that group or others can write or,
// by role, one the wrong account owns.
//
// Limits: POSIX mode bits and ownership only. Access control lists and other extended attributes are not inspected
// (Node has no API for them). A check holds at the moment it runs: the credential files are read once, at start-up; the
// generation file at start-up and for every operation. The rules need a POSIX host (an effective uid); where there is
// none (Windows) a credential file is refused (src/cms/credential-files.ts). Every reason is a fixed text: never a path,
// a name of an account or a value.
//
// The ancestor replacement race. The directories are lstat()ed
// one by one and the file is then opened by its full path; O_NOFOLLOW guards only the last component. Between the walk
// and the open, an account that can write the parent of some directory in the path could rename that directory away
// and put a symbolic link or another directory in its place, and the open would follow it. Node core offers no openat2
// (RESOLVE_NO_SYMLINKS / RESOLVE_BENEATH) and no openat, so the walk and the open cannot be made one operation here.
// What bounds it:
// - who can win it: only an account that can write some ancestor, which the walk has just found to be root or, by role,
//   the directory's owner: for the generation file the operator (never the service: a service-owned ancestor is
//   refused), for a credential file root or the service itself. Changing a directory's mode or owner to let another
//   account in needs the owner or root as well;
// - what the substitute must still pass: the opened file is checked on fstat of the descriptor actually read, so a
//   substituted generation file must still be a regular file the service does not own and that group and others cannot
//   write; a substituted credential file must still be the service's own (or root's) private file. A service account
//   can therefore never make another service read a file of its choosing, and can only point itself at a file it could
//   already read.
// Within the threat model (the services are mutually distrusting; root and the operator administer the host and are
// trusted), the race gives no account a capability it lacks without it. A compromised operator or root is outside this
// check: it can rewrite the generation file directly (an external anchor would answer that; none is implemented).
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import path from 'node:path'

/** The fields of a file's status the rules read (node:fs Stats has them). */
export type FileStatus = {
  readonly mode: number
  readonly uid: number
  readonly gid: number
  readonly size: number
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

/** A process's effective OS identity. */
export type ProcessIdentity = { readonly uid: number; readonly gid: number }

/** This process's effective identity, or null on a platform without one (Windows). */
export function processIdentity(): ProcessIdentity | null {
  if (typeof process.geteuid !== 'function' || typeof process.getegid !== 'function') return null
  return { uid: process.geteuid(), gid: process.getegid() }
}

/** Open for reading, never through a final symbolic link, never waiting on a FIFO. */
export const NO_FOLLOW_READ: number = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const GROUP_OR_OTHER_WRITE = 0o022
const GROUP_OR_OTHER_ANY = 0o077

/** Which file a rule is for: who may own it and which permission bits it may carry. */
export type FileRole = 'credential' | 'generation'

/** The file's own rule (on fstat of the open descriptor). Null when it holds; otherwise a fixed reason. */
export function fileProblem(role: FileRole, status: FileStatus, identity: ProcessIdentity): string | null {
  if (status.isSymbolicLink()) return 'a symbolic link (refused)'
  if (!status.isFile()) return 'not a regular file'
  if (role === 'credential') {
    if (status.uid !== identity.uid && status.uid !== 0) return 'owned by another account (only this service or root may own it)'
    if ((status.mode & GROUP_OR_OTHER_ANY) !== 0) return 'readable or writable by group or others'
    return null
  }
  if (status.uid === identity.uid) return 'owned by this service, which could change it'
  if ((status.mode & GROUP_OR_OTHER_WRITE) !== 0) return 'writable by group or others'
  return null
}

/** The rule of each directory above the file (on lstat). Null when it holds; otherwise a fixed reason. */
export function directoryProblem(role: FileRole, status: FileStatus, identity: ProcessIdentity): string | null {
  if (status.isSymbolicLink()) return 'in a path with a symbolic link'
  if (!status.isDirectory()) return 'in a path through something that is not a directory'
  if ((status.mode & GROUP_OR_OTHER_WRITE) !== 0) return 'in a directory that group or others can change'
  if (role === 'credential' && status.uid !== identity.uid && status.uid !== 0) return 'in a directory owned by another account'
  if (role === 'generation' && status.uid === identity.uid) return 'in a directory this service owns, where it could replace the file'
  return null
}

/** Null when `file` is an absolute path in normal form (no `.`, `..`, doubled or trailing separator). */
export function pathProblem(file: string): string | null {
  if (file.length === 0 || !path.isAbsolute(file) || path.resolve(file) !== file) return 'not a normalized absolute path'
  return null
}

/** The directories above an absolute path, from the root down (the path itself excluded). */
export function ancestorsOf(file: string): string[] {
  const directories: string[] = []
  let current = path.dirname(file)
  for (;;) {
    directories.unshift(current)
    const parent = path.dirname(current)
    if (parent === current) return directories
    current = parent
  }
}

/** The file-system calls the rules make; node:fs by default, a double in the unit tests. */
export type CustodyFs = {
  lstat(file: string): FileStatus
  open(file: string, flags: number): number
  fstat(descriptor: number): FileStatus
  read(descriptor: number, buffer: Buffer, offset: number, length: number): number
  close(descriptor: number): void
}

export const nodeCustodyFs: CustodyFs = {
  lstat: (file) => lstatSync(file),
  open: (file, flags) => openSync(file, flags),
  fstat: (descriptor) => fstatSync(descriptor),
  read: (descriptor, buffer, offset, length) => readSync(descriptor, buffer, offset, length, null),
  close: (descriptor) => closeSync(descriptor),
}

export type Guarded = { readonly text: string; readonly status: FileStatus } | { readonly problem: string }

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })

function openProblem(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ELOOP' || code === 'EMLINK' ? 'a symbolic link (refused)' : 'missing or unreadable'
}

/** At most `maxBytes` of strict UTF-8 from an open descriptor. */
function readText(fs: CustodyFs, descriptor: number, size: number, maxBytes: number): { readonly text: string } | { readonly problem: string } {
  if (size > maxBytes) return { problem: 'larger than this file can be' }
  const buffer = Buffer.alloc(maxBytes + 1)
  let length = 0
  while (length < buffer.length) {
    const count = fs.read(descriptor, buffer, length, buffer.length - length)
    if (count <= 0) break
    length += count
  }
  if (length > maxBytes) return { problem: 'larger than this file can be' }
  try { return { text: strictUtf8.decode(buffer.subarray(0, length)) } } catch { return { problem: 'not UTF-8 text' } }
}

/**
 * Reads `file` under `role`'s rules for `identity`: the path, every directory above it, then the file through one
 * no-follow descriptor, at most `maxBytes` of UTF-8 text. Never throws; a refusal is `{ problem }`, a fixed reason.
 */
export function readGuarded(role: FileRole, file: string, identity: ProcessIdentity, maxBytes: number, fs: CustodyFs = nodeCustodyFs): Guarded {
  const bad = pathProblem(file)
  if (bad) return { problem: bad }
  for (const directory of ancestorsOf(file)) {
    let status: FileStatus
    try { status = fs.lstat(directory) } catch { return { problem: 'in a path that cannot be read' } }
    const problem = directoryProblem(role, status, identity)
    if (problem) return { problem }
  }
  let descriptor: number
  try { descriptor = fs.open(file, NO_FOLLOW_READ) } catch (error) { return { problem: openProblem(error) } }
  try {
    const status = fs.fstat(descriptor)
    const problem = fileProblem(role, status, identity)
    if (problem) return { problem }
    const read = readText(fs, descriptor, status.size, maxBytes)
    return 'problem' in read ? read : { text: read.text, status }
  } catch {
    return { problem: 'missing or unreadable' }
  } finally {
    try { fs.close(descriptor) } catch { /* already closed */ }
  }
}
