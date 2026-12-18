// The session token: Payload 3.90.2's HS256 JWT, signed and checked
// with node:crypto only.
//
// The format is kept so that, while Payload still runs, a session signed in
// natively is accepted by Payload's JWT strategy and a Payload session by this
// module (the cookie name stays `payload-token`). Read from the installed
// source:
// - key (`payload/dist/index.js`, `init`): Payload replaces the configured
//   secret with the first 32 hex characters of its SHA-256, and signs with the
//   UTF-8 bytes of those 32 characters (`new TextEncoder().encode(secret)` in
//   `auth/jwt.js` and `auth/strategies/jwt.js`);
// - protected header (`auth/jwt.js`): `{"alg":"HS256","authVersion":1,"typ":"JWT"}`,
//   with `authVersion` from `auth/jwtAuth.js`;
// - claims: Payload signs the fields saved to the JWT (`role`, `active`), then
//   `id`, `collection`, `email` and `sid`, and `iat`/`exp` (eight hours apart).
//   Its strategy reads only `id`, `collection` and `sid` and then the user row.
//
// A token is only a pointer to a session row, never authority: who the owner
// is, whether the account is active and whether the session still exists are
// read from the database on every request (`sessions.ts`). That is why this
// module signs the minimum (`id`, `collection`, `sid`, `iat`, `exp`): no e-mail,
// role or active flag in the cookie.
//
// Stricter than Payload's `jwtVerify`, which also accepts HS384/HS512 under the
// same key and tokens without `exp`: here the header must be exactly the one
// above, the signature exactly HS256 in canonical base64url, the claims only
// Payload's known names with the expected types, `exp` present and at most
// eight hours after `iat`, and `iat` at most five seconds in the injected
// clock's future (the clock-skew rule).

import { createHash, createHmac, createSecretKey, timingSafeEqual, type KeyObject } from 'node:crypto'

import { AUTH_REASONS, MAX_CLOCK_SKEW_SECONDS, SESSION_LIFETIME_SECONDS } from './policy'
import { NativeOperationError } from '../security/native-error'

export const SIGNING_KEY_OPERATION = 'auth.signing-key'

/** The session ids Payload 3.90.2 issues (`uuid` v4, lowercase); the same rule as `src/cms/calculated-price-approvals.ts`. */
export const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The collection every session belongs to. */
export const USERS_COLLECTION = 'users'

/** `JWT_AUTH_VERSION` of `payload/dist/auth/jwtAuth.js`. */
const AUTH_VERSION = 1
const HEADER_JSON = JSON.stringify({ alg: 'HS256', authVersion: AUTH_VERSION, typ: 'JWT' })
const HEADER = Buffer.from(HEADER_JSON, 'utf8').toString('base64url')
/** Payload's minimum secret length, as its removed configuration required. */
const MIN_SECRET_LENGTH = 32
/** The placeholder of the example settings (.env.example, .env.hosted.example): a published value, never a secret. */
const EXAMPLE_SECRET_PREFIX = 'replace-with-'
/** Longer than any token Payload or this module signs for this collection. */
const MAX_TOKEN_LENGTH = 4096
const TOKEN_SHAPE = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/
/** Claims Payload 3.90.2 signs for this collection; anything else refuses the token. */
const REQUIRED_CLAIMS = ['id', 'collection', 'sid', 'iat', 'exp'] as const
const OPTIONAL_CLAIMS: Readonly<Record<string, (value: unknown) => boolean>> = Object.freeze({
  email: (value: unknown) => typeof value === 'string',
  role: (value: unknown) => typeof value === 'string',
  active: (value: unknown) => typeof value === 'boolean',
})

declare const signingKeyBrand: unique symbol
/** An opaque handle: the derived key is held out of reach of logging, inspection and serialization. */
export type SessionSigningKey = { readonly [signingKeyBrand]: true }
const keys = new WeakMap<object, KeyObject>()

/**
 * Derives Payload's signing key from the configured secret, exactly as `payload/dist/index.js` does. Refuses a missing
 * or short secret and the example settings' placeholder: the refusal the removed Payload configuration made at start,
 * which no longer ran at the Manager's runtime once Payload was removed from it (it is made here, at the Manager's
 * start-up and in the deployment preflight).
 */
export function sessionSigningKey(secret: string): SessionSigningKey {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH || secret.startsWith(EXAMPLE_SECRET_PREFIX)) {
    throw new NativeOperationError(SIGNING_KEY_OPERATION, 'invalid', null, AUTH_REASONS['signing-secret'])
  }
  const payloadSecret = createHash('sha256').update(secret).digest('hex').slice(0, 32)
  const handle = Object.freeze(Object.create(null)) as SessionSigningKey
  keys.set(handle, createSecretKey(Buffer.from(payloadSecret, 'utf8')))
  return handle
}

function keyOf(handle: SessionSigningKey): KeyObject | null {
  return typeof handle === 'object' && handle !== null ? keys.get(handle) ?? null : null
}

/** What a valid token says, after its signature and every claim were checked. Times in seconds. */
export type SessionTokenClaims = {
  readonly userId: number
  readonly sessionId: string
  readonly issuedAt: number
  readonly expiresAt: number
}

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function signature(key: KeyObject, signed: string): Buffer {
  return createHmac('sha256', key).update(signed, 'ascii').digest()
}

/** Signs a session token in Payload's format. Throws only on a programming error (bad key or claims). */
export function signSessionToken(signingKey: SessionSigningKey, claims: SessionTokenClaims): string {
  const key = keyOf(signingKey)
  const { userId, sessionId, issuedAt, expiresAt } = claims
  if (!key || !isPositiveId(userId) || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)
    || !isSeconds(issuedAt) || !isSeconds(expiresAt) || expiresAt <= issuedAt || expiresAt - issuedAt > SESSION_LIFETIME_SECONDS) {
    throw new NativeOperationError(SIGNING_KEY_OPERATION, 'invalid', null, AUTH_REASONS['invalid-session'])
  }
  const body = Buffer.from(JSON.stringify({ id: userId, collection: USERS_COLLECTION, sid: sessionId, iat: issuedAt, exp: expiresAt }), 'utf8').toString('base64url')
  const signed = `${HEADER}.${body}`
  return `${signed}.${signature(key, signed).toString('base64url')}`
}

/** base64url that re-encodes to itself: no padding, no trailing bits, so one token has one spelling. */
function canonical(part: string): Buffer | null {
  const bytes = Buffer.from(part, 'base64url')
  return bytes.toString('base64url') === part ? bytes : null
}

function plainObject(json: Buffer): Record<string, unknown> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(json.toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/**
 * The claims of a valid, unexpired token, or null. Checks, in order: length and
 * shape; the HS256 signature in constant time (before any JSON is parsed); the
 * exact header; the claim names and types; `exp` after `now` and at most eight
 * hours after `iat`. `nowMs` is the injected clock. A null result means "not
 * authenticated"; it never hides a database failure, because none is involved.
 */
export function readSessionToken(signingKey: SessionSigningKey, token: unknown, nowMs: number): SessionTokenClaims | null {
  const key = keyOf(signingKey)
  if (!key || typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !Number.isFinite(nowMs)) return null
  const shape = TOKEN_SHAPE.exec(token)
  if (!shape) return null
  const [, headerPart, claimsPart, signaturePart] = shape
  const provided = canonical(signaturePart)
  const expected = signature(key, `${headerPart}.${claimsPart}`)
  if (!provided || provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null

  const headerBytes = canonical(headerPart)
  const claimsBytes = canonical(claimsPart)
  if (!headerBytes || !claimsBytes) return null
  const header = plainObject(headerBytes)
  if (!header || Object.keys(header).length !== 3 || header.alg !== 'HS256' || header.authVersion !== AUTH_VERSION || header.typ !== 'JWT') return null

  const claims = plainObject(claimsBytes)
  if (!claims) return null
  for (const name of Object.keys(claims)) {
    if ((REQUIRED_CLAIMS as readonly string[]).includes(name)) continue
    const check = Object.prototype.hasOwnProperty.call(OPTIONAL_CLAIMS, name) ? OPTIONAL_CLAIMS[name] : undefined
    if (!check || !check(claims[name])) return null
  }
  const { id, collection, sid, iat, exp } = claims
  if (!isPositiveId(id) || collection !== USERS_COLLECTION || typeof sid !== 'string' || !SESSION_ID_PATTERN.test(sid)) return null
  if (!isSeconds(iat) || !isSeconds(exp) || exp <= iat || exp - iat > SESSION_LIFETIME_SECONDS) return null
  // jose's rule, which Payload uses: expired when `exp <= floor(now / 1000)`.
  if (exp <= Math.floor(nowMs / 1000)) return null
  // The clock-skew rule: issued more than 5 s in the future means the clocks disagree; fail closed.
  if (iat * 1000 > nowMs + MAX_CLOCK_SKEW_SECONDS * 1000) return null
  return Object.freeze({ userId: id, sessionId: sid, issuedAt: iat, expiresAt: exp })
}
