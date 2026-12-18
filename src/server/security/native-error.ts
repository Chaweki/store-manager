// The sanitized failure every native module throws.
//
// The message is a fixed string chosen from the operation and category. It
// never carries the driver's message, SQL text, bound values, connection
// details or row contents, and the original error is not attached as `cause`.
// Only a well-formed five-character SQLSTATE sent by the server is kept, for
// diagnosis.
//
// The shared contract: four categories for writes and authentication, and an
// optional `reason`. A reason is a constant code a module declares once with
// `nativeReasons(...)`, from string literals only (a non-literal string does
// not type-check, and an undeclared value is dropped at runtime). The HTTP
// mapping of a later switch turns a reason into an owner-facing message. The
// message stays `${operation}: ${category}`, so existing callers and tests are
// unaffected.

export type NativeFailureCategory =
  /** No acceptable principal was supplied; nothing was read or written. */
  | 'forbidden'
  /** The database refused or failed; see `reason` for what is known about the outcome. */
  | 'unavailable'
  /** A row did not satisfy the module's invariants; the whole result is refused. */
  | 'unreadable'
  /** The caller's arguments or the requested change were refused before anything was written. */
  | 'invalid'
  /** The target does not exist, or is not visible to this principal. */
  | 'not-found'
  /** Refused by a concurrent change, a uniqueness rule or a database guard; nothing was written. */
  | 'conflict'
  /** No valid credentials or session. Unlike 'forbidden', no principal exists at all. */
  | 'unauthenticated'

declare const reasonBrand: unique symbol
/** A constant reason code declared with `nativeReasons`. */
export type NativeReason = string & { readonly [reasonBrand]: true }

const SQLSTATE = /^[0-9A-Z]{5}$/
const REASON = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const declared = new Set<string>()

/**
 * Declares a module's reason codes, at module load, from string literals:
 * `const R = nativeReasons('duplicate-slug', 'photo-limit')`, then `R['duplicate-slug']`.
 * Throws on a malformed code (kebab-case, at most 64 characters), so a module bug is loud.
 */
export function nativeReasons<const T extends readonly string[]>(
  ...codes: T & (string extends T[number] ? never : unknown)
): { readonly [K in T[number]]: NativeReason } {
  const result: Record<string, NativeReason> = {}
  for (const code of codes as readonly unknown[]) {
    if (typeof code !== 'string' || code.length > 64 || !REASON.test(code)) throw new Error('Invalid native reason code')
    declared.add(code)
    result[code] = code as NativeReason
  }
  return Object.freeze(result) as { readonly [K in T[number]]: NativeReason }
}

export class NativeOperationError extends Error {
  readonly operation: string
  readonly category: NativeFailureCategory
  readonly sqlState: string | null
  readonly reason: NativeReason | null

  constructor(operation: string, category: NativeFailureCategory, sqlState: string | null = null, reason: NativeReason | null = null) {
    super(`${operation}: ${category}`)
    this.name = 'NativeOperationError'
    this.operation = operation
    this.category = category
    this.sqlState = sqlState !== null && SQLSTATE.test(sqlState) ? sqlState : null
    this.reason = typeof reason === 'string' && declared.has(reason) ? reason : null
  }

  /** Only these fields are ever serialized, whatever the error went through. */
  toJSON(): { name: string; operation: string; category: NativeFailureCategory; sqlState: string | null; reason: string | null } {
    return { name: this.name, operation: this.operation, category: this.category, sqlState: this.sqlState, reason: this.reason }
  }
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

/**
 * The SQLSTATE of a server error; null otherwise. Reads own data properties
 * only (a getter never runs), and ignores Node system errors such as EPIPE,
 * which have five-letter codes but carry `errno` or `syscall`.
 */
export function sqlStateOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  try {
    if (ownData(error, 'errno') !== undefined || ownData(error, 'syscall') !== undefined) return null
    const code = ownData(error, 'code')
    return typeof code === 'string' && SQLSTATE.test(code) ? code : null
  } catch {
    return null
  }
}

/** True for an ErrorResponse from PostgreSQL (pg sets `severity` and `code` as own data properties). */
export function isServerError(error: unknown): boolean {
  if (sqlStateOf(error) === null) return false
  try {
    return typeof ownData(error as object, 'severity') === 'string'
  } catch {
    return false
  }
}

/** Maps any driver failure to an 'unavailable' error, keeping only a server SQLSTATE. Never throws. */
export function unavailable(operation: string, error: unknown, reason: NativeReason | null = null): NativeOperationError {
  return new NativeOperationError(operation, 'unavailable', sqlStateOf(error), reason)
}
