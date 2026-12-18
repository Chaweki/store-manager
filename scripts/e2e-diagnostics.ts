// Diagnostics of the browser lane (scripts/run-v3-e2e.ts). TEST HARNESS ONLY: it reads process and log state, and
// changes nothing in the application.
//
// - processState: the lane's server processes and the owners of its ports, read from /proc on Linux: process id,
//   parent, process group, state, name and command line, never an environment. The lane's secrets reach its processes
//   through their environments, never their command lines.
// - exportDiagnostics: after a failed run, copies these into artifacts/v3-e2e-diagnostics/<run>/:
//   - the run's text logs;
//   - the lane's state at the failure;
//   - Playwright's JSON results and error contexts.
//   Each file is first sanitized:
//   - the checkout, temporary and home folders become placeholders;
//   - every secret of the run, and the password of any connection string or credential assignment, becomes <redacted>.
//   Each file is then checked again. A file is withheld if it still holds any of these: a secret of the run; a
//   connection string with a password; a credential assignment; a private key; an access token; a long hexadecimal
//   string; a local or user's folder. Only the name of the failed check is listed, never the value. Binary files
//   (screenshots among them) are never exported.
// - checkDiagnosticsFolder: the same checks, run again by CI on the whole folder before uploading it
//   (scripts/check-e2e-diagnostics.ts). CI uploads the folder only when the job failed and every file passed.
import { mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type DiagnosticsContext = {
  /** Every secret value of the run (passwords, the signing secret, the test marker). */
  secrets: readonly string[]
  /** Local folders replaced by a placeholder: the checkout, the temporary folder, the home folder. */
  folders: readonly { path: string; label: string }[]
}

export type ExportResult = { exported: string[]; withheld: { name: string; reasons: string[] }[] }
/** A file to export, or a text written by the runner itself (the lane's state at the failure). */
export type DiagnosticsSource = { name: string; file: string } | { name: string; text: string }

const REDACTED = '<redacted>'
/** scheme://user:password@ (the password is replaced; a URI without a password is left as it is). */
const CREDENTIAL_URI = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/'"<>]+:)([^\s@/'"<>]+)@/gi
/** NAME=value or NAME: value for a name that holds a credential (the value is replaced). */
const CREDENTIAL_ASSIGNMENT = /\b([A-Z][A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|PRIVATE_KEY|DATABASE_URI|_MARKER)\s*[=:]\s*)(["']?)([^\s"'<>]+)\2/g
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/
/** A GitHub token, or a JSON Web Token (the Manager's session cookie is one). */
const ACCESS_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/
/** 32 hexadecimal digits or more: the run's passwords, signing secret and marker have that form (redacted first). */
const LONG_HEX = /(?<![0-9A-Za-z])[0-9A-Fa-f]{32,}(?![0-9A-Za-z])/
/**
 * A user's own folder on Windows, macOS or Linux, also as a file:// URL (Node's stack traces), and root's home. The
 * runner's checkout and home are replaced before this check.
 */
const USER_FOLDER = /\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>]+|(?:^|[\s"'(=]|file:\/\/)\/(?:(?:home|Users)\/[^/\s"'<>]+|root\/)/
/** At most this many bytes of a log are exported (its end, where a failure is). */
export const EXPORT_LIMIT = 1024 * 1024

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Every spelling of a folder a log may hold: as given, with forward slashes, and (Windows) with doubled backslashes. */
function folderSpellings(folder: string): string[] {
  const trimmed = folder.replace(/[\\/]+$/, '')
  return [...new Set([trimmed, trimmed.replace(/\\/g, '/'), trimmed.replace(/\\/g, '\\\\')])].filter((value) => value.length > 1)
}

/** Every spelling of a secret a log may hold: as given and percent-encoded (a connection string). */
function secretSpellings(secret: string): string[] {
  return [...new Set([secret, encodeURIComponent(secret)])].filter((value) => value.length >= 8)
}

export function sanitizeDiagnostics(text: string, context: DiagnosticsContext): string {
  let out = text
  for (const secret of context.secrets) for (const spelling of secretSpellings(secret)) out = out.split(spelling).join(REDACTED)
  out = out.replace(CREDENTIAL_URI, (_, prefix: string) => `${prefix}${REDACTED}@`)
  out = out.replace(CREDENTIAL_ASSIGNMENT, (_, name: string, quote: string) => `${name}${quote}${REDACTED}${quote}`)
  // Longest folder first, so that the checkout inside the home folder becomes <checkout>, not <home>/….
  const folders = context.folders.flatMap((folder) => folderSpellings(folder.path).map((spelling) => ({ spelling, label: folder.label })))
    .sort((a, b) => b.spelling.length - a.spelling.length)
  for (const { spelling, label } of folders) out = out.replace(new RegExp(escape(spelling), process.platform === 'win32' ? 'gi' : 'g'), label)
  return out
}

/** The checks a text fails, by name only (never the value that failed). An empty list: safe to export. */
export function sensitiveFindings(text: string, context: DiagnosticsContext): string[] {
  const findings: string[] = []
  if (context.secrets.some((secret) => secretSpellings(secret).some((spelling) => text.includes(spelling)))) findings.push('a secret of the run')
  if ([...text.matchAll(CREDENTIAL_URI)].some((match) => match[2] !== REDACTED)) findings.push('a connection string with a password')
  if ([...text.matchAll(CREDENTIAL_ASSIGNMENT)].some((match) => match[3] !== REDACTED)) findings.push('a credential assignment')
  if (PRIVATE_KEY.test(text)) findings.push('a private key')
  if (ACCESS_TOKEN.test(text)) findings.push('an access token')
  if (LONG_HEX.test(text)) findings.push('a long hexadecimal string')
  const lower = text.toLowerCase()
  if (context.folders.some((folder) => folderSpellings(folder.path).some((spelling) => lower.includes(spelling.toLowerCase())))) findings.push('a local folder of this run')
  if (USER_FOLDER.test(text)) findings.push("a user's folder")
  return findings
}

/**
 * Copies each text source into `destination`, sanitized and checked (see the header). Returns what was exported and
 * what was withheld, and writes MANIFEST.txt listing both.
 */
export function exportDiagnostics(sources: readonly DiagnosticsSource[], destination: string, context: DiagnosticsContext): ExportResult {
  const result: ExportResult = { exported: [], withheld: [] }
  mkdirSync(destination, { recursive: true })
  for (const source of sources) {
    let bytes: Buffer
    try { bytes = 'text' in source ? Buffer.from(source.text, 'utf8') : readFileSync(source.file) } catch { continue }
    if (bytes.includes(0)) { result.withheld.push({ name: source.name, reasons: ['binary file'] }); continue }
    const truncated = bytes.length > EXPORT_LIMIT
    const text = (truncated ? `[first ${bytes.length - EXPORT_LIMIT} bytes omitted]\n` : '') + bytes.subarray(Math.max(0, bytes.length - EXPORT_LIMIT)).toString('utf8')
    const sanitized = sanitizeDiagnostics(text, context)
    const findings = sensitiveFindings(sanitized, context)
    if (findings.length) { result.withheld.push({ name: source.name, reasons: findings }); continue }
    writeFileSync(path.join(destination, source.name), sanitized)
    result.exported.push(source.name)
  }
  const manifest = [
    'Browser lane diagnostics (scripts/e2e-diagnostics.ts).',
    "Each file was sanitized (local folders, the run's secrets and credential values replaced) and checked again before",
    'export; a file that failed a check is withheld. Never exported: environments, binary files (screenshots).',
    '',
    ...result.exported.map((name) => `exported  ${name}`),
    ...result.withheld.map((entry) => `withheld  ${entry.name}: ${entry.reasons.join(', ')}`),
  ]
  writeFileSync(path.join(destination, 'MANIFEST.txt'), `${manifest.join('\n')}\n`)
  return result
}

/** What CI accepts in the diagnostics folder: text files of these kinds only (scripts/check-e2e-diagnostics.ts). */
export const DIAGNOSTICS_FILE = /^[A-Za-z0-9._-]+\.(?:log|txt|json|md)$/

/**
 * Checks every file under `folder` again, as CI does before uploading it: a regular text file of an expected kind,
 * within the export limit, that passes every check of sensitiveFindings. Returns each file (relative to `folder`), its
 * size and the names of the checks it failed (never a value).
 */
export function checkDiagnosticsFolder(folder: string, context: DiagnosticsContext): { file: string; bytes: number; findings: string[] }[] {
  const report: { file: string; bytes: number; findings: string[] }[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const file = path.relative(folder, full).split(path.sep).join('/')
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.isFile()) { report.push({ file, bytes: 0, findings: ['not a regular file'] }); continue }
      const bytes = readFileSync(full)
      const findings: string[] = []
      if (!DIAGNOSTICS_FILE.test(entry.name)) findings.push('an unexpected kind of file')
      if (bytes.length > EXPORT_LIMIT + 4096) findings.push('larger than the export limit')
      if (bytes.includes(0)) findings.push('a binary file')
      else findings.push(...sensitiveFindings(bytes.toString('utf8'), context))
      report.push({ file, bytes: bytes.length, findings })
    }
  }
  walk(folder)
  return report
}

// ---- process and port state (Linux) ----------------------------------------------------------------------------------

export type ProcessRow = { pid: number; name: string; state: string; ppid: number; pgid: number }

/** /proc/<pid>/stat: the name is in parentheses and may itself hold spaces and parentheses. */
export function parseStat(text: string): ProcessRow | null {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const rest = text.slice(close + 2).split(' ')
  const pid = Number(text.slice(0, open).trim())
  const ppid = Number(rest[1])
  const pgid = Number(rest[2])
  if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !Number.isInteger(pgid)) return null
  return { pid, name: text.slice(open + 1, close), state: rest[0] ?? '?', ppid, pgid }
}

/** /proc/net/tcp or tcp6: socket inode → local port, for the LISTEN sockets (state 0A) on the given ports. */
export function listeningInodes(text: string, ports: readonly number[]): Map<string, number> {
  const found = new Map<string, number>()
  for (const line of text.split('\n').slice(1)) {
    const columns = line.trim().split(/\s+/)
    if (columns.length < 10 || columns[3] !== '0A') continue
    const port = parseInt(columns[1].split(':')[1] ?? '', 16)
    if (ports.includes(port)) found.set(columns[9], port)
  }
  return found
}

function readProcesses(): Map<number, ProcessRow & { args: string }> {
  const rows = new Map<number, ProcessRow & { args: string }>()
  for (const entry of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const row = parseStat(readFileSync(`/proc/${entry}/stat`, 'utf8'))
      if (!row) continue
      const args = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ')
      rows.set(row.pid, { ...row, args })
    } catch { /* the process ended meanwhile */ }
  }
  return rows
}

/** The non-zombie processes of a process group (Linux), or null where /proc is not available. */
export function groupMembers(pgid: number): number[] | null {
  if (process.platform !== 'linux') return null
  return [...readProcesses().values()].filter((row) => row.pgid === pgid && row.state !== 'Z').map((row) => row.pid)
}

/**
 * The lane's processes (descendants of `self` and members of `groups`, which keep their group when they outlive their
 * parent) and the owner of each LISTEN socket on `ports`. Linux only: elsewhere one line says so.
 */
export function processState(settings: { self: number; groups: readonly number[]; ports: readonly number[] }): string[] {
  if (process.platform !== 'linux') return [`process table: not read on ${process.platform}`]
  const rows = readProcesses()
  const descends = (pid: number) => { for (let current = rows.get(pid), hops = 0; current && hops < 64; current = rows.get(current.ppid), hops++) if (current.ppid === settings.self) return true; return false }
  const lane = [...rows.values()].filter((row) => row.pid !== settings.self && (settings.groups.includes(row.pgid) || descends(row.pid)))
  const lines = lane.map((row) => `process ${row.pid} parent ${row.ppid} group ${row.pgid} state ${row.state} [${row.name}] ${row.args.slice(0, 200)}`)
  const inodes = new Map<string, number>()
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try { for (const [inode, port] of listeningInodes(readFileSync(file, 'utf8'), settings.ports)) inodes.set(inode, port) } catch { /* no IPv6 table */ }
  }
  const owners = new Map<number, number[]>()
  if (inodes.size) {
    for (const pid of rows.keys()) {
      try {
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          const socket = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))
          const port = socket ? inodes.get(socket[1]) : undefined
          if (port !== undefined && !(owners.get(port) ?? []).includes(pid)) owners.set(port, [...(owners.get(port) ?? []), pid])
        }
      } catch { /* not ours to read, or ended */ }
    }
  }
  for (const port of settings.ports) {
    const holders = owners.get(port) ?? []
    const listening = [...inodes.values()].includes(port)
    lines.push(!listening ? `port ${port}: no listener`
      : `port ${port}: LISTEN, held by ${holders.length ? holders.map((pid) => { const row = rows.get(pid); return `process ${pid}${row ? ` [${row.name}] group ${row.pgid}` : ''}` }).join(', ') : 'a process this runner cannot read'}`)
  }
  return lines.length ? lines : ['no lane process']
}
