// Password verification compatible with what Payload 3.90.2 stores.
//
// Read from the installed source, `payload/dist/auth/strategies/local/`
// (`generatePasswordSaltHash.js`, `authenticate.js`):
// - `salt` is 32 random bytes written as 64 hex characters. PBKDF2 receives
//   that hex *text* as its salt (the UTF-8 bytes of the string), not the
//   decoded bytes;
// - current hashes are `pbkdf2-sha256-v1:` followed by the hex of a 32-byte
//   PBKDF2-HMAC-SHA256 key, 600,000 iterations;
// - legacy hashes (no prefix) are the hex of a 512-byte key, 25,000 iterations.
//   Payload still accepts them and rewrites them in the current format at the
//   next successful sign-in; `verifyPassword` reports `needsUpgrade` so the
//   sign-in can do the same;
// - the comparison is constant time (`timingSafeEqual`).
//
// Stricter than Payload, on purpose: a stored hash must be exactly the hex
// length of its format (Payload's `Buffer.from(…, 'hex')` silently stops at the
// first non-hex character and then fails the length check, so both refuse).
//
// Equal-cost dummy work: when there is no usable stored hash (unknown e-mail,
// inactive or locked account, missing or malformed hash) the same PBKDF2 runs
// with the current parameters against a fixed salt, so a refusal takes as long
// as a wrong password on a current-format account. A legacy-format account
// costs about two thirds of that, until its first successful sign-in upgrades it.
//
// Bounded: every PBKDF2 here, the dummy work included, needs a held permit of
// the process's password-work limiter (`password-work.ts`); without one nothing
// is computed.

import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'

import { holdsPasswordWork, PASSWORD_WORK_OPERATION, type PasswordPermit } from './password-work'
import { AUTH_REASONS, MAX_CREDENTIAL_LENGTH } from './policy'
import { NativeOperationError, unavailable } from '../security/native-error'

export const CURRENT_HASH_PREFIX = 'pbkdf2-sha256-v1:'

const CURRENT = Object.freeze({ iterations: 600_000, keyLength: 32 })
const LEGACY = Object.freeze({ iterations: 25_000, keyLength: 512 })
const CURRENT_HEX = /^[0-9a-fA-F]{64}$/
const LEGACY_HEX = /^[0-9a-fA-F]{1024}$/
/** Payload's salts are 64 hex characters; anything up to this length is still accepted as text. */
const MAX_SALT_LENGTH = 1024

/** A fixed salt for the dummy work; its result is compared with a buffer no password can produce on purpose. */
const DUMMY_SALT = 'store-manager-dummy-salt-000000000000000000000000000000000000000'
const DUMMY_EXPECTED = Buffer.alloc(CURRENT.keyLength)

export type StoredPassword = { readonly hash: string; readonly salt: string }

export type PasswordCheck = {
  readonly valid: boolean
  /** True when the password was valid against a legacy-format hash. */
  readonly needsUpgrade: boolean
}

type Parameters = { readonly iterations: number; readonly keyLength: number; readonly expected: Buffer; readonly salt: string; readonly legacy: boolean }

function parametersOf(stored: unknown): Parameters | null {
  if (typeof stored !== 'object' || stored === null) return null
  const { hash, salt } = stored as { hash?: unknown; salt?: unknown }
  if (typeof hash !== 'string' || typeof salt !== 'string' || salt.length === 0 || salt.length > MAX_SALT_LENGTH) return null
  if (hash.startsWith(CURRENT_HASH_PREFIX)) {
    const hex = hash.slice(CURRENT_HASH_PREFIX.length)
    if (!CURRENT_HEX.test(hex)) return null
    return { ...CURRENT, expected: Buffer.from(hex, 'hex'), salt, legacy: false }
  }
  if (!LEGACY_HEX.test(hash)) return null
  return { ...LEGACY, expected: Buffer.from(hash, 'hex'), salt, legacy: true }
}

function derive(password: string, salt: string, iterations: number, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, iterations, keyLength, 'sha256', (error, key) => (error ? reject(error) : resolve(key)))
  })
}

function requirePermit(permit: PasswordPermit): void {
  if (!holdsPasswordWork(permit)) throw new NativeOperationError(PASSWORD_WORK_OPERATION, 'unavailable', null, AUTH_REASONS['password-work-options'])
}

/**
 * Checks a password against a stored hash in either Payload format, under a
 * held permit. With no usable stored hash it does the same work and answers
 * `valid: false`. Never throws for a wrong or missing hash; a failure of the
 * crypto library itself is reported as invalid too (it carries no data the
 * caller could use). Throws, computing nothing, without a held permit.
 */
export async function verifyPassword(permit: PasswordPermit, password: string, stored: StoredPassword | null): Promise<PasswordCheck> {
  requirePermit(permit)
  const parameters = typeof password === 'string' ? parametersOf(stored) : null
  const input = typeof password === 'string' ? password : ''
  try {
    if (!parameters) {
      const dummy = await derive(input, DUMMY_SALT, CURRENT.iterations, CURRENT.keyLength)
      timingSafeEqual(dummy, DUMMY_EXPECTED)
      return Object.freeze({ valid: false, needsUpgrade: false })
    }
    const derived = await derive(input, parameters.salt, parameters.iterations, parameters.keyLength)
    const valid = derived.length === parameters.expected.length && timingSafeEqual(derived, parameters.expected)
    return Object.freeze({ valid, needsUpgrade: valid && parameters.legacy })
  } catch {
    return Object.freeze({ valid: false, needsUpgrade: false })
  }
}

export const PASSWORD_HASH_OPERATION = 'auth.password-hash'

/**
 * A new hash in Payload's current format: what Payload's `generatePasswordSaltHash`
 * writes (without its field validation, which belongs to whoever sets a password).
 * Under a held permit, like `verifyPassword`.
 */
export async function hashPassword(permit: PasswordPermit, password: string): Promise<StoredPassword> {
  requirePermit(permit)
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_CREDENTIAL_LENGTH) {
    throw new NativeOperationError(PASSWORD_HASH_OPERATION, 'invalid', null, AUTH_REASONS['credentials-malformed'])
  }
  try {
    const salt = (await new Promise<Buffer>((resolve, reject) => randomBytes(32, (error, bytes) => (error ? reject(error) : resolve(bytes))))).toString('hex')
    const key = await derive(password, salt, CURRENT.iterations, CURRENT.keyLength)
    return Object.freeze({ hash: `${CURRENT_HASH_PREFIX}${key.toString('hex')}`, salt })
  } catch (error) {
    throw unavailable(PASSWORD_HASH_OPERATION, error)
  }
}
