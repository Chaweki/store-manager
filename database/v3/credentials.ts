// The V3 local data home and its owner-only secret files (the runtime logins' passwords, the development
// database's settings). DEVELOPMENT AND LOCAL OPERATION ONLY: not a secrets manager.
//
// The data home is DJS_V3_HOME, or %LOCALAPPDATA%\StoreManager\data (Windows), ~/.local/share/store-manager
// elsewhere. Every comparison uses CANONICAL paths (realpath of the nearest existing ancestor, so junctions, symbolic
// links and file-system aliases such as Windows' packaged-app AppData redirection resolve), and the home is refused when
// it overlaps (equals, contains or lies inside) the repository or any of its worktrees; when an existing component of
// its path is a symbolic link or a junction; or when an existing directory is not what it claims to be (a link, another user's, or
// swapped while its permissions change). The functions below work on the canonical path only.
//
// A secret file is created exclusively (never overwritten), made owner-only, CHECKED owner-only, and only then written:
// - POSIX: the directory 0700 and the file 0600, owned by this process's user (mode and uid checked on the file itself);
// - Windows: inheritance removed and a single ACE granting the current user (its SID, from whoami.exe) full control, on
//   the directory (inherited by new files) and on the file; checked by reading the file's DACL (icacls /save, SDDL): it
//   must be protected and grant nobody else. Administrators and SYSTEM can still take ownership, as of any file.
// An existing secret file is read only when it is still owner-only and complete; otherwise it is refused, never repaired
// (a file others could read may have leaked). Messages name the file, never a value.
import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeSync, chmodSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseEnv } from 'node:util'

/** A refusal before any database change: a fixed message, exit status 2. */
export class V3Refusal extends Error {}

const WINDOWS = process.platform === 'win32'
const system32 = (exe: string) => path.join(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', exe)

const comparable = (p: string) => (WINDOWS ? p.toLowerCase() : p)
const samePath = (a: string, b: string) => comparable(path.resolve(a)) === comparable(path.resolve(b))
/** True when `child` is `parent` or lies inside it (both canonical). */
function within(child: string, parent: string): boolean {
  const relative = path.relative(comparable(parent), comparable(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** The canonical form of `p`: the realpath of its nearest existing ancestor, followed by the components that do not exist yet. */
export function canonicalPath(p: string): string {
  let existing = path.resolve(p)
  const missing: string[] = []
  for (;;) {
    try {
      return path.join(realpathSync.native(existing), ...missing.reverse())
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = path.dirname(existing)
      if (parent === existing) return path.resolve(p)
      missing.push(path.basename(existing))
      existing = parent
    }
  }
}

/** The first existing component of `p` (from its root down) that is a symbolic link or a junction, or null. */
export function linkInPath(p: string): string | null {
  const absolute = path.resolve(p)
  const parts = absolute.slice(path.parse(absolute).root.length).split(path.sep).filter(Boolean)
  let current = path.parse(absolute).root
  for (const part of parts) {
    current = path.join(current, part)
    let stat
    try { stat = lstatSync(current) } catch { return null }
    if (stat.isSymbolicLink()) return current
  }
  return null
}

/** The repository's main checkout and every worktree (git worktree list), canonical; [root] when git cannot tell. */
function repositoryPaths(root: string): string[] {
  const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true })
  const paths = listed.status === 0 ? listed.stdout.split(/\r?\n/).filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length)) : []
  return [root, ...paths].map((p) => canonicalPath(p))
}

/** The V3 data home, canonical (not created here). Refused when it overlaps the repository, a worktree or a V2 home. */
export function v3Home(env: Record<string, string | undefined> = process.env, root: string = process.cwd()): string {
  let lexical: string
  if (env.DJS_V3_HOME) {
    if (!path.isAbsolute(env.DJS_V3_HOME)) throw new V3Refusal('DJS_V3_HOME must be an absolute path')
    lexical = path.resolve(env.DJS_V3_HOME)
  } else if (WINDOWS && env.LOCALAPPDATA) {
    lexical = path.join(env.LOCALAPPDATA, 'StoreManager', 'data')
  } else {
    lexical = path.join(os.homedir(), '.local', 'share', 'store-manager')
  }
  const link = linkInPath(lexical)
  if (link) throw new V3Refusal(`The V3 data home's path goes through a symbolic link or junction (${link}); set DJS_V3_HOME to a path without one`)
  const home = canonicalPath(lexical)
  for (const checkout of repositoryPaths(root)) {
    if (within(home, checkout) || within(checkout, home)) throw new V3Refusal(`The V3 data home (${home}) overlaps this repository or one of its worktrees (${checkout}); set DJS_V3_HOME elsewhere`)
  }
  return home
}

let sid: string | undefined
/** The current Windows user's SID (whoami.exe /user, CSV: locale-independent). */
function currentSid(): string {
  if (sid) return sid
  const result = spawnSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
  const match = /"(S-1-[0-9-]+)"\s*$/.exec(result.stdout ?? '')
  if (result.status !== 0 || !match) throw new V3Refusal('Could not read the current Windows user\'s SID (whoami.exe /user)')
  sid = match[1]
  return sid
}

function restrictWindows(target: string, directory: boolean): void {
  const grant = `*${currentSid()}:${directory ? '(OI)(CI)F' : 'F'}`
  const result = spawnSync(system32('icacls.exe'), [target, '/inheritance:r', '/grant:r', grant, '/q'], { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new V3Refusal(`Could not make ${target} owner-only (icacls exit ${result.status})`)
}

/** The DACL of `target` as SDDL (icacls /save writes UTF-16 text: the name, then the SDDL). */
function windowsDacl(target: string): string {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'djs-v3-acl-'))
  try {
    const out = path.join(scratch, 'acl.txt')
    const result = spawnSync(system32('icacls.exe'), [target, '/save', out, '/q'], { encoding: 'utf8', windowsHide: true })
    if (result.status !== 0) throw new V3Refusal(`Could not read the access list of ${target} (icacls exit ${result.status})`)
    const lines = readFileSync(out).toString('utf16le').replace(/^\uFEFF/, '').split(/\r?\n/)
    return lines.find((line) => line.startsWith('D:')) ?? ''
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** A Windows access list read as SDDL: whether it is protected (no inheritance), and its entries (split on « ; »). */
function windowsAccessList(target: string): { protected: boolean; aces: string[][] } | null {
  const match = /^D:([A-Z]*)((?:\([^)]*\))*)/.exec(windowsDacl(target))
  if (!match) return null
  return { protected: match[1].includes('P'), aces: [...match[2].matchAll(/\(([^)]*)\)/g)].map((m) => m[1].split(';')) }
}

/** The entries of a Windows access list that do not allow the current user (empty: only the current user). */
function otherEntriesProblem(aces: readonly string[][]): string | null {
  if (!aces.length) return 'its access list is empty'
  const others = aces.filter((ace) => ace[0] !== 'A' || ace[5] !== currentSid())
  if (others.length) return `its access list grants ${others.length} other entr${others.length === 1 ? 'y' : 'ies'} (${others.map((ace) => `${ace[0]}:${ace[5]}`).join(', ')})`
  return null
}

/** ownerOnlyProblem's answer when Windows cannot read the access list (a read error, not a widened access list). */
export const ACCESS_LIST_UNREADABLE = 'its access list could not be read'

/** Why `target` is not owner-only, or null when it is. */
export function ownerOnlyProblem(target: string): string | null {
  const stat = lstatSync(target)
  if (stat.isSymbolicLink()) return 'it is a symbolic link'
  if (WINDOWS) {
    const acl = windowsAccessList(target)
    if (!acl) return ACCESS_LIST_UNREADABLE
    if (!acl.protected) return 'it inherits access from its parent folder'
    return otherEntriesProblem(acl.aces)
  }
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return 'it is owned by another user'
  if ((stat.mode & 0o077) !== 0) return `its mode is ${(stat.mode & 0o777).toString(8)} (group or others have access)`
  return null
}

/**
 * Why a file another program wrote (gpg's encrypted backup) is not owner-only, or null.
 * POSIX: exactly ownerOnlyProblem. Windows: a file created in a folder INHERITS the folder's access list, which
 * ownerOnlyProblem refuses; here an inherited list is accepted when every entry still allows the current user only AND
 * the folder itself is owner-only (ownerOnlyProblem): what the file inherits can then be nobody else's.
 */
export function ownerOnlyInFolderProblem(target: string): string | null {
  if (!WINDOWS) return ownerOnlyProblem(target)
  const stat = lstatSync(target)
  if (stat.isSymbolicLink()) return 'it is a symbolic link'
  const acl = windowsAccessList(target)
  if (!acl) return ACCESS_LIST_UNREADABLE
  const others = otherEntriesProblem(acl.aces)
  if (others) return others
  if (acl.protected) return null
  const folder = ownerOnlyProblem(path.dirname(target))
  return folder ? `it inherits access from its folder, which is not owner-only (${folder})` : null
}

/**
 * Every checkout `root` belongs to, for the held directory's check: Git's own list
 * (the main checkout and every worktree), plus every ancestor of `root` holding a `.git` entry (a directory, or a
 * worktree's file). Unlike repositoryPaths (the V3 data home's check, unchanged), a Git that cannot list the worktrees
 * REFUSES: the held directory is never checked against the current checkout alone.
 */
function checkoutsOrRefuse(root: string): string[] {
  const listed = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true })
  const paths = listed.status === 0 ? listed.stdout.split(/\r?\n/).filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length)) : []
  if (!paths.length) {
    const why = listed.error ? listed.error.message : `exit ${String(listed.status)}`
    throw new V3Refusal(`Git could not list this repository's worktrees (git worktree list: ${why}): a held directory cannot be checked against them; refused before anything is created`)
  }
  const ancestors: string[] = []
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    try { lstatSync(path.join(dir, '.git')); ancestors.push(dir) } catch { /* no .git entry here */ }
    if (path.dirname(dir) === dir) break
  }
  return [root, ...paths, ...ancestors].map((p) => canonicalPath(p))
}

/**
 * The repository checkout or worktree that `p` overlaps (equals, contains or lies
 * inside), canonical; null when it overlaps none. Throws V3Refusal when Git cannot list the worktrees. Files the
 * operator holds (snapshots, inventories, backups) must never lie where Git could pick them up.
 */
export function repositoryOverlap(p: string, root: string): string | null {
  const canonical = canonicalPath(p)
  for (const checkout of checkoutsOrRefuse(root)) if (within(canonical, checkout) || within(checkout, canonical)) return checkout
  return null
}

export function assertOwnerOnly(target: string, label: string): void {
  const problem = ownerOnlyProblem(target)
  if (problem) throw new V3Refusal(`${label} (${target}) is not owner-only: ${problem}. Refused; it is left as it is`)
}

/** The identity of an existing directory or file, checked before its permissions change: no link, canonical, ours. */
function identity(target: string, kind: 'directory' | 'file'): { dev: number; ino: number } {
  const stat = lstatSync(target)
  if (stat.isSymbolicLink()) throw new V3Refusal(`${target} is a symbolic link or junction; refused before changing its permissions`)
  if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) throw new V3Refusal(`${target} is not a ${kind}; refused before changing its permissions`)
  if (!samePath(realpathSync.native(target), target)) throw new V3Refusal(`${target} resolves elsewhere (${realpathSync.native(target)}); refused before changing its permissions`)
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new V3Refusal(`${target} belongs to another user; refused before changing its permissions`)
  return { dev: stat.dev, ino: stat.ino }
}

function sameIdentity(target: string, kind: 'directory' | 'file', before: { dev: number; ino: number }): void {
  const after = identity(target, kind)
  if (after.dev !== before.dev || after.ino !== before.ino) throw new V3Refusal(`${target} was replaced while its permissions changed; refused`)
}

/**
 * Creates `dir` (and its missing parents) if needed and makes it owner-only; then checks it. `dir` must be canonical
 * (v3Home's answer) and free of links; an existing directory's identity is checked before its permissions change, and
 * again after. `label` names the directory in a refusal (the held directory is not the V3 data home).
 */
export function ensurePrivateDirectory(dir: string, label = 'The V3 data home'): void {
  if (!samePath(canonicalPath(dir), dir) || linkInPath(dir)) throw new V3Refusal(`${dir} is not a canonical path without links; refused before creating or changing it`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const before = identity(dir, 'directory')
  if (WINDOWS) restrictWindows(dir, true)
  else chmodSync(dir, 0o700)
  sameIdentity(dir, 'directory', before)
  assertOwnerOnly(dir, label)
}

/**
 * ensurePrivateDirectory's check WITHOUT its changes: `dir` must already be a
 * directory (no link), canonical and free of links, and owner-only. Nothing is created and no permission changes, so a
 * wrong but existing directory is refused exactly as it is.
 */
export function checkPrivateDirectory(dir: string, label: string): void {
  if (!samePath(canonicalPath(dir), dir) || linkInPath(dir)) throw new V3Refusal(`${label} (${dir}) is not a canonical path without links; refused, left as it is`)
  let stat
  try { stat = lstatSync(dir) } catch { throw new V3Refusal(`${label} (${dir}) does not exist; nothing was created`) }
  if (!stat.isDirectory()) throw new V3Refusal(`${label} (${dir}) is not a directory; refused, left as it is`)
  assertOwnerOnly(dir, label)
}

/**
 * Writes a new secret file: created exclusively (an existing file is never overwritten), made owner-only and checked
 * BEFORE the secret is written to it. A failure leaves at most an empty or partial file, which a later read refuses.
 */
export function writePrivateFile(file: string, text: string, label: string): void {
  closeSync(openSync(file, 'wx', 0o600))
  const created = identity(file, 'file')
  if (WINDOWS) restrictWindows(file, false)
  sameIdentity(file, 'file', created)
  assertOwnerOnly(file, label)
  const fd = openSync(file, 'r+')
  try {
    if (!WINDOWS && (fstatSync(fd).mode & 0o077) !== 0) throw new V3Refusal(`${label} (${file}) is not owner-only`)
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  assertOwnerOnly(file, label)
}

/** A secret KEY=value file: null when absent; refused when not owner-only, not a regular file or missing a key. */
export function readPrivateEnvFile(file: string, required: readonly string[], label: string): Record<string, string> | null {
  let stat
  try { stat = lstatSync(file) } catch { return null }
  if (!stat.isFile()) throw new V3Refusal(`${label} (${file}) is not a regular file`)
  assertOwnerOnly(file, label)
  const values = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>
  const missing = required.filter((key) => !values[key])
  if (missing.length) throw new V3Refusal(`${label} (${file}) is incomplete (missing ${missing.join(', ')}); it was left as it is: remove it only if no installation uses its credentials`)
  return values
}

/** KEY=value lines under a comment header, for writePrivateFile. */
export function envText(header: readonly string[], values: Record<string, string>): string {
  return [...header.map((line) => `# ${line}`), ...Object.entries(values).map(([key, value]) => `${key}=${value}`), ''].join('\n')
}
