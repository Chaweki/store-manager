// Credential files.
//
// A process may read its secrets from files named by <NAME>_FILE instead of the environment it was started with. A secret
// in a variable reaches whoever can read the process's environment (a parent process, anything that prints it); a
// credential file is readable by the process's own OS identity only (src/cms/file-custody.ts: owned by it or by root, no
// permission bit for group or others, no symbolic link in its path, no directory above it that group or others can
// change).
//
// - A file is optional (local and test modes); the variables keep working (the local lanes use them). A file the rules
//   refuse stops the process before it opens a connection or a port.
// - A credential given both ways is refused, and so is a credential file of another process (the issuer holds no writer
//   credential, the writer no session signing key; their own validators refuse the variables).
//
// Loading reads the files once, at start-up (the Manager's instrumentation hook), and keeps the
// values in the process-local credential store (src/cms/credential-store.ts). They are never written into `process.env`:
// no child process inherits them, nothing that copies or prints the environment sees them, and /proc/<pid>/environ, the
// service definition and the parent never hold them. The validators and readers
// take runtimeSettings() (the environment with the stored credentials over it, a new object) instead of `process.env`.
// Refusals name the variable only: never a path, an account or a value.
import { credentialHolder as credentialHolderOfProcess, storeCredentials, type CredentialLease } from './credential-store'
import { nodeCustodyFs, processIdentity, readGuarded, type CustodyFs, type ProcessIdentity } from './file-custody'

type Environment = Record<string, string | undefined>

export type CredentialHolder = 'manager' | 'issuer' | 'writer'

/** The secrets each process holds (the settings its validators read), each deliverable as <NAME>_FILE. */
export const HOLDER_CREDENTIALS: Readonly<Record<CredentialHolder, readonly string[]>> = Object.freeze({
  // The Manager also holds the issuance signing key; the issuer no session signing secret.
  manager: Object.freeze(['DJS_DATABASE_URI', 'DJS_PAYLOAD_SECRET', 'DJS_WRITER_SERVICE_TOKEN', 'DJS_ISSUER_SERVICE_TOKEN', 'DJS_MEDIA_S3_SECRET_ACCESS_KEY', 'DJS_ISSUANCE_SIGNING_KEY']),
  issuer: Object.freeze(['DJS_ISSUER_DATABASE_URI', 'DJS_ISSUER_SERVICE_TOKEN']),
  writer: Object.freeze(['DJS_DATABASE_URI', 'DJS_WRITER_SERVICE_TOKEN', 'DJS_MEDIA_S3_SECRET_ACCESS_KEY']),
})

/** The largest credential file (a database URI, a token, a key). */
export const CREDENTIAL_MAX_BYTES = 16_384

/** Settings named like a credential file that are not one. */
const NOT_CREDENTIAL_FILES: ReadonlySet<string> = new Set(['DJS_V205_GENERATION_FILE'])
const FILE_VARIABLE = /^DJS_[A-Z0-9_]+_FILE$/

/** A fixed refusal: the variable's name, never its path or its value. */
export class CredentialRefusal extends Error {}

/** Every credential-file variable set in `env` (DJS_*_FILE, the generation file excepted). */
export function credentialFileVariables(env: Environment): string[] {
  return Object.keys(env).filter((name) => env[name] !== undefined && FILE_VARIABLE.test(name) && !NOT_CREDENTIAL_FILES.has(name)).sort()
}

export type CredentialRead = { readonly text: string } | { readonly problem: string }
export type CredentialReader = (file: string, identity: ProcessIdentity) => CredentialRead

/** One credential: the file's rules, then one line of printable text (one final newline allowed). */
export function readCredentialFile(file: string, identity: ProcessIdentity, fs: CustodyFs = nodeCustodyFs): CredentialRead {
  const read = readGuarded('credential', file, identity, CREDENTIAL_MAX_BYTES, fs)
  if ('problem' in read) return read
  const value = read.text.endsWith('\n') ? read.text.slice(0, -1) : read.text
  return credentialText(value)
}

/** Null-free, newline-free, non-empty text: what a URI, a token or a key is. */
export function credentialText(value: string): CredentialRead {
  if (value.length === 0) return { problem: 'empty' }
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return { problem: 'not one line of printable text' }
  }
  return { text: value }
}

export type CredentialOptions = {
  /** The process's identity; this process's by default (tests pass one). */
  readonly identity?: ProcessIdentity | null
  /** How a credential file is read; readCredentialFile by default. */
  readonly read?: CredentialReader
}

/**
 * The credentials of `holder` from their files, by name. Throws CredentialRefusal on any rule above; reads nothing
 * before the variables themselves are coherent.
 */
export function resolveCredentials(holder: CredentialHolder, env: Environment, options: CredentialOptions = {}): ReadonlyMap<string, string> {
  const own = HOLDER_CREDENTIALS[holder]
  for (const variable of credentialFileVariables(env)) {
    if (!own.includes(variable.slice(0, -'_FILE'.length))) throw new CredentialRefusal(`${variable} names no credential of the ${holder}`)
  }
  for (const name of own) {
    const variable = `${name}_FILE`
    if (env[variable] !== undefined && env[name] !== undefined) throw new CredentialRefusal(`${name} and ${variable} are both set: give the credential once, as a file`)
  }
  const files = own.filter((name) => env[`${name}_FILE`] !== undefined)
  const values = new Map<string, string>()
  if (files.length === 0) return values
  const identity = options.identity !== undefined ? options.identity : processIdentity()
  if (!identity) throw new CredentialRefusal('Credential files are refused: no OS identity')
  const read = options.read ?? ((file: string, who: ProcessIdentity) => readCredentialFile(file, who))
  for (const name of files) {
    const variable = `${name}_FILE`
    const result = read(env[variable] ?? '', identity)
    if ('problem' in result) throw new CredentialRefusal(`${variable} is refused: ${result.problem}`)
    values.set(name, result.text)
  }
  return values
}

/** What one load did: how many credentials it read from files, and the lease on what it stored (null: it stored nothing). */
export type LoadedCredentials = { readonly count: number; readonly lease: CredentialLease | null }

/**
 * loadCredentials, answering the lease on what this call stored: a start-up that fails after loading releases exactly
 * that (releaseCredentials; src/cms/manager-startup.ts). A second call for the same holder stores nothing and answers no
 * lease, so it can never release what an earlier call stored.
 */
export function acquireCredentials(holder: CredentialHolder, env: Environment = process.env, options: CredentialOptions = {}): LoadedCredentials {
  const loaded = credentialHolderOfProcess()
  if (loaded === holder) return { count: 0, lease: null }
  if (loaded !== null) throw new CredentialRefusal('This process already holds another process\'s credentials')
  const values = resolveCredentials(holder, env, options)
  return { count: values.size, lease: storeCredentials(holder, values) }
}

/**
 * Resolves the credentials of `holder` from the file variables of `env` (this process's environment by default) and keeps
 * them in the process-local store (src/cms/credential-store.ts), once per process: a second call for the same holder
 * does nothing, a call for another holder is refused. `env` is only read, never written. Answers the number of
 * credentials read from files.
 */
export function loadCredentials(holder: CredentialHolder, env: Environment = process.env, options: CredentialOptions = {}): number {
  return acquireCredentials(holder, env, options).count
}
