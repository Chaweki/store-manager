// The native database authority's operator scripts, shared pieces: the administrator's own database connection and
// the fixed names the authority creates. Used by scripts/v3-install.ts, scripts/v3-verify.ts, scripts/bootstrap-owner.ts
// and database/v3/local.ts; no application code imports this file.
//
// The administrator connection comes from DJS_ADMIN_DATABASE_URI (never an application variable, so no process env file
// is ever reused for it): explicit credentials, host, port and database, no URL options (an option such as sslmode
// could weaken TLS). A loopback host connects without TLS; any other host needs a CA bundle file (--ca-file=<path>)
// and connects with verified TLS only. Refusals are fixed messages: no URI, credential, path or other value.
import { X509Certificate } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Client, type ClientConfig } from 'pg'

export const ADMIN_URI_VARIABLE = 'DJS_ADMIN_DATABASE_URI'

/** The three logins of the earlier staged profile (not part of this repository). */
export const LOGINS = ['djs_v205_runtime', 'djs_v205_writer', 'djs_v205_issuer'] as const
export type Login = (typeof LOGINS)[number]
/** The NOLOGIN owners the authority files create (000, 001, the creation files, 030, 040, 050, 060). */
export const OWNER_ROLES = ['djs_grant_issuer', 'djs_grant_verifier', 'djs_product_editor', 'djs_draft_creator', 'djs_runtime_auth',
  'djs_runtime_collections', 'djs_runtime_media', 'djs_runtime_currency'] as const
/** Every role an installation creates (cluster-wide). */
export const INSTALLED_ROLES: readonly string[] = [...LOGINS, ...OWNER_ROLES]
/** The catalogue checks every installation must pass (staged-roles.sql, 000, 001, 030). */
export const VERIFIERS = ['djs_v205_verify', 'djs_grant_verify', 'djs_editor_verify', 'djs_runtime_verify'] as const

/** A refusal before anything was changed: a fixed message, exit status 2. */
export class OperatorRefusal extends Error {}

/** The loopback host names (as URL.hostname spells them). */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])
/** A database name the operator can type and the guards compare: lowercase identifier characters only. */
export const DATABASE_NAME = /^[a-z_][a-z0-9_]{0,62}$/
/** Never a hosted target (the guards refuse them too). */
export const NOT_HOSTED = new Set(['djs_test', 'djs_dev', 'template0', 'template1'])

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/** A bundle of current PEM CA certificates only (databaseProfile's rule for DJS_DATABASE_CA_CERT), normalized. */
export function caBundle(raw: string | undefined, label: string): string {
  if (!raw?.trim()) throw new OperatorRefusal(`${label} must contain PEM CA certificates`)
  const pem = raw.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim()
  const blocks = pem.match(PEM) ?? []
  if (!blocks.length || pem.replace(PEM, '').trim()) throw new OperatorRefusal(`${label} must contain only PEM CA certificates`)
  const now = Date.now()
  for (const block of blocks) {
    let valid = false
    try {
      const certificate = new X509Certificate(block)
      valid = certificate.ca && now >= Date.parse(certificate.validFrom) && now <= Date.parse(certificate.validTo)
    } catch {
      valid = false
    }
    if (!valid) throw new OperatorRefusal(`${label} must contain valid, current CA certificates`)
  }
  return `${blocks.join('\n')}\n`
}

export type AdminConnection = { readonly config: ClientConfig; readonly database: string; readonly loopback: boolean }

/** The administrator's connection settings from `raw` (a URI) and, for a non-loopback host, its CA bundle. */
export function adminConnection(raw: string | undefined, ca: string | undefined, variable: string = ADMIN_URI_VARIABLE, env: Record<string, string | undefined> = process.env): AdminConnection {
  if (!raw) throw new OperatorRefusal(`${variable} is required`)
  let uri: URL
  try { uri = new URL(raw) } catch { throw new OperatorRefusal(`${variable} must be a PostgreSQL URI`) }
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || !uri.username || !uri.password || !uri.hostname || !uri.port || uri.pathname.length < 2
    || uri.search || uri.hash) {
    throw new OperatorRefusal(`${variable} requires explicit credentials, host, port and database, without URL options`)
  }
  let database: string
  let user: string
  let password: string
  try {
    database = decodeURIComponent(uri.pathname.slice(1))
    user = decodeURIComponent(uri.username)
    password = decodeURIComponent(uri.password)
  } catch {
    throw new OperatorRefusal(`${variable} must be a PostgreSQL URI`)
  }
  if (!DATABASE_NAME.test(database)) throw new OperatorRefusal(`${variable} must name a database of lowercase identifier characters`)
  const port = Number(uri.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new OperatorRefusal(`${variable} requires a valid port`)
  const loopback = LOOPBACK_HOSTS.has(uri.hostname)
  if (!loopback && ca === undefined) throw new OperatorRefusal('A non-loopback administrator connection requires --ca-file (verified TLS)')
  if (!loopback && env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new OperatorRefusal('NODE_TLS_REJECT_UNAUTHORIZED=0 is refused for a non-loopback administrator connection')
  const ssl = ca === undefined ? false : { rejectUnauthorized: true as const, ca: caBundle(ca, 'The CA file') }
  const host = uri.hostname.replace(/^\[(.+)\]$/, '$1')
  // Parts, not the connection string: nothing in the URI can override the TLS settings.
  return { config: { host, port, user, password, database, ssl, connectionTimeoutMillis: 10_000, application_name: 'djs-native-operator' }, database, loopback }
}

/** Reads a small regular file the operator named (never a link, a directory or a device). */
export async function readOperatorFile(file: string, label: string, maxBytes = 262_144): Promise<string> {
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('not a small regular file')
    return await readFile(file, 'utf8')
  } catch {
    throw new OperatorRefusal(`${label} is not a readable regular file`)
  }
}

/** Connects; a connection that errors later is reported by the next query, never as an unhandled 'error'. */
export async function connectAdmin(config: ClientConfig): Promise<Client> {
  const client = new Client(config)
  client.on('error', () => undefined)
  try {
    await client.connect()
  } catch {
    await client.end().catch(() => undefined)
    throw new OperatorRefusal('The administrator connection failed')
  }
  return client
}

/** `name=value` command-line options; every option once, only the known ones, no positional argument. */
export function parseOptions(argv: readonly string[], known: readonly string[]): Map<string, string> {
  const options = new Map<string, string>()
  for (const argument of argv) {
    const match = /^--([a-z][a-z-]*)=(.*)$/s.exec(argument)
    if (!match || !known.includes(match[1])) throw new OperatorRefusal('Unknown argument')
    if (options.has(match[1])) throw new OperatorRefusal(`--${match[1]} given twice`)
    if (match[2].length === 0) throw new OperatorRefusal(`--${match[1]} needs a value`)
    options.set(match[1], match[2])
  }
  return options
}

/** A PostgreSQL error as one bounded line: its SQLSTATE, message and detail (from the authority's own SQL), no values. */
export function describeError(error: unknown): string {
  const { code, message, detail } = (error ?? {}) as { code?: unknown; message?: unknown; detail?: unknown }
  // Control characters (a newline in a detail, say) become spaces: one report line per failure.
  const clean = (value: unknown) => typeof value === 'string'
    ? Array.from(value, (character) => (character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? ' ' : character)).join('').slice(0, 400)
    : ''
  const sqlstate = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'no SQLSTATE'
  const text = clean(message) || 'no message'
  return clean(detail) ? `${sqlstate} ${text} (${clean(detail)})` : `${sqlstate} ${text}`
}

/** One report line: `PASS`, `FAIL`, `SKIP` or another status, the subject, and a fixed detail. */
export function line(status: string, subject: string, detail = ''): string {
  return `${status.padEnd(6)} ${subject}${detail ? ` — ${detail}` : ''}`
}

/** True when `moduleUrl` is the script node was started with (the CLI entry), false when it is imported. */
export function isMain(moduleUrl: string): boolean {
  const entry = process.argv[1]
  return typeof entry === 'string' && pathToFileURL(path.resolve(entry)).href === moduleUrl
}
