import type { ProfileKind } from '../../../domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '../../../domain/currency-registry'

// The one browser sequence of the four reference-data writes: re-authenticate, issue a nonce, write. Both pages call it
// (« Taux de change » for the sources, their deactivation and the rates; « Arrondi des prix » for the store rules). The
// gold quotes do not use it: no password and no nonce there.
//
// The sequence, as the routes take it (src/cms/pricing-reference-writes.ts, src/cms/manager-json-nonce.ts; the same
// order as the services integration test, tests/integration/multi-currency-services.test.ts):
// 1. POST /manager/api/auth/reauth `{ password }`: the password is checked like a sign-in and the session is rotated,
//    so the cookie the next two requests carry names a session signed in just now (the authentication freshness rule:
//    at most 5 minutes);
// 2. POST <route> with `x-djs-nonce-issue: 1` and the body's exact bytes: `{ nonce }`, bound to this session, this path
//    and these bytes, alive 30 s;
// 3. at once, POST <route> with `x-djs-nonce: <nonce>` and the byte-identical body.
// The body is serialized ONCE (UTF-8 bytes) and the same bytes are sent to the issue and to the write; the content type
// is exactly `application/json` (no parameter: the route compares it as is); at most 4 096 bytes, checked before any
// request. The password goes to the re-authentication only, never to the reference route.
//
// Every answer maps to one typed outcome. Nothing is retried automatically: a refused or failed attempt ends here, and
// the owner starts again (with the password again). Once the write is sent, an answer that is not exactly « saved » or
// a known refusal is `outcome_unknown`: the page says to reload and check, never « saved » and never « nothing saved ».

export type ReferenceWriteOperation = 'rate-profile-create' | 'rate-profile-deactivate' | 'exchange-rate-set' | 'store-rules-set'

/** The routes' exact paths (PRICING_REFERENCE_OPERATIONS in src/cms/pricing-reference-writes.ts; the test compares). */
export const REFERENCE_WRITE_PATHS: Readonly<Record<ReferenceWriteOperation, string>> = Object.freeze({
  'rate-profile-create': '/manager/api/pricing/rate-sources',
  'rate-profile-deactivate': '/manager/api/pricing/rate-sources/deactivation',
  'exchange-rate-set': '/manager/api/pricing/rates',
  'store-rules-set': '/manager/api/pricing/store-rules',
})

export const REAUTH_PATH = '/manager/api/auth/reauth'
/** The only content type the JSON nonce takes (JSON_NONCE_CONTENT_TYPE), sent without any parameter. */
export const REFERENCE_WRITE_CONTENT_TYPE = 'application/json'
/** JSON_NONCE_MAX_BODY_BYTES: a larger body is refused here, before any request. */
export const REFERENCE_WRITE_MAX_BYTES = 4096
/** The nonce's lifetime on the server (djs_v3_nonce_issue). */
export const NONCE_LIFETIME_MS = 30_000
/** A write that cannot start this soon after its issue was sent is not sent: its nonce may already be dead. */
export const NONCE_SEND_WINDOW_MS = 25_000
/** Each request gives up after this long: before the write, nothing was written; after, the outcome is unknown. */
export const REFERENCE_REQUEST_TIMEOUT_MS = 15_000

/** The routes' strict bodies (parsePricingReferenceRequest): exactly these keys, values already canonical. */
export interface ReferenceWriteBodies {
  readonly 'rate-profile-create': { readonly kind: ProfileKind; readonly label: string }
  readonly 'rate-profile-deactivate': { readonly profile: number }
  readonly 'exchange-rate-set': {
    readonly profile: number
    readonly base: RegistryCurrency
    readonly quote: RegistryCurrency
    /** The canonical 10-decimal form (`readTypedRate(...).canonical`). */
    readonly rate: string
    readonly expectedActive: number | null
    readonly expectedRevision: number | null
  }
  readonly 'store-rules-set': {
    readonly increments: Readonly<Partial<Record<RegistryCurrency, number>>>
    readonly expectedActive: number | null
    readonly expectedRevision: number | null
  }
}

export type ReferenceWriteOutcome =
  /** 200 `{ status: 'saved', id }`: exactly one write. */
  | { readonly status: 'saved'; readonly id: number }
  /** The re-authentication refused the password (401 « Invalid credentials »): nothing was sent to the route. */
  | { readonly status: 'credentials_refused' }
  /** 401 « Sign in as the owner », at any step: the session is gone. Nothing was written. */
  | { readonly status: 'session_ended' }
  /** 403 `reauthentication_required` or « Invalid nonce »: identity to confirm again. Nothing was written. */
  | { readonly status: 'reauthentication_required' }
  /** 409 `conflict`: the chain head moved, the source is deactivated, or the name is taken. Nothing was written. */
  | { readonly status: 'conflict' }
  /** 400, 413, or another 403 (origin): the request was refused. Nothing was written. */
  | { readonly status: 'invalid' }
  /** 503 « Changes are paused; try again later »: the write gate or the limits. Nothing was written. */
  | { readonly status: 'paused' }
  /** 503 « Unavailable », or no usable nonce in time. Nothing was written. */
  | { readonly status: 'unavailable' }
  /** No answer before the write was sent (network, time-out): nothing was written. */
  | { readonly status: 'network' }
  /** The write was sent and no trustworthy answer came back (500, no answer, an unreadable 200): one write or none. */
  | { readonly status: 'outcome_unknown' }

export type ReferenceWriteStatus = ReferenceWriteOutcome['status']

export interface ReferenceWriteDependencies {
  readonly fetch: typeof fetch
  /** Milliseconds, for the nonce's send window. */
  readonly now: () => number
}

const DEFAULT_DEPENDENCIES: ReferenceWriteDependencies = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
}

/**
 * The routes' fixed error texts (src/cms/manager-route.ts, manager-json-nonce.ts, pricing-reference-writes.ts,
 * native-auth.ts), compared, never shown: they tell two answers of one status apart, and once the write is sent only an
 * answer carrying one of them is believed to say « nothing was written ». reference-write.test.ts checks that
 * the sources still hold each of them. Plain constants, so the interface catalogue does not take them for messages (as
 * gold-quote-requests.ts).
 */
const SIGN_IN_AS_OWNER = 'Sign in as the owner'
const PAUSED = 'Changes are paused; try again later'
const INVALID_NONCE = 'Invalid nonce'
const INVALID_REQUEST = 'Invalid request'
const TOO_LARGE = 'Request too large'
const INVALID_ORIGIN = 'Invalid origin'
const UNAVAILABLE = 'Unavailable'
const OWNER_CHECK_FAILED = 'The Manager is temporarily unavailable. Please try again.'

export const REFERENCE_ROUTE_TEXTS = Object.freeze({
  signIn: SIGN_IN_AS_OWNER,
  paused: PAUSED,
  invalidNonce: INVALID_NONCE,
  invalidRequest: INVALID_REQUEST,
  tooLarge: TOO_LARGE,
  invalidOrigin: INVALID_ORIGIN,
  unavailable: UNAVAILABLE,
  ownerCheckFailed: OWNER_CHECK_FAILED,
})

const outcome = <S extends Exclude<ReferenceWriteStatus, 'saved'>>(status: S) => Object.freeze({ status }) as Extract<ReferenceWriteOutcome, { status: S }>

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647
}

/** One request; null when no answer came (network failure, abort, time-out). Never throws. */
async function send(dependencies: ReferenceWriteDependencies, path: string, headers: Record<string, string>, body: Uint8Array<ArrayBuffer> | string): Promise<Response | null> {
  try {
    return await dependencies.fetch(path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, body,
      signal: AbortSignal.timeout(REFERENCE_REQUEST_TIMEOUT_MS),
    })
  } catch {
    return null
  }
}

/** The answer's JSON, or null when it has none or cannot be read. Never throws. */
async function jsonOf(response: Response): Promise<unknown> {
  try { return await response.json() } catch { return null }
}

const errorText = (body: unknown): string | null => isPlainObject(body) && typeof body.error === 'string' ? body.error : null

/** The re-authentication's refusals (failureResponse, credentialsOf in src/cms/native-auth.ts). */
function reauthRefusal(status: number, body: unknown): ReferenceWriteOutcome {
  if (status === 401) return errorText(body) === SIGN_IN_AS_OWNER ? outcome('session_ended') : outcome('credentials_refused')
  if (status === 400 || status === 403 || status === 413) return outcome('invalid')
  return outcome('unavailable')
}

/**
 * The route's own refusal of a sent write, recognised by its status AND its fixed text or state (pricingReferenceAnswer,
 * managerJsonNonce, checkedOwnerSession); null for anything else, which may come from a proxy or the platform after the
 * write committed.
 */
function statedRefusal(status: number, body: unknown): ReferenceWriteOutcome | null {
  const error = errorText(body)
  const state = isPlainObject(body) ? body.status : undefined
  const texts = REFERENCE_ROUTE_TEXTS
  if (status === 400 && error === texts.invalidRequest) return outcome('invalid')
  if (status === 413 && error === texts.tooLarge) return outcome('invalid')
  if (status === 401 && error === texts.signIn) return outcome('session_ended')
  if (status === 403 && (state === 'reauthentication_required' || error === texts.invalidNonce)) return outcome('reauthentication_required')
  if (status === 403 && error === texts.invalidOrigin) return outcome('invalid')
  if (status === 409 && state === 'conflict') return outcome('conflict')
  if (status === 503 && error === texts.paused) return outcome('paused')
  if (status === 503 && error === texts.unavailable) return outcome('unavailable')
  if (status === 500 && error === texts.ownerCheckFailed) return outcome('unavailable')
  return null
}

/**
 * A refusal of the route, at the issue or at the write (pricingReferenceAnswer, managerJsonNonce). `sent` is true for
 * the write: only the route's stated refusals then say « nothing written »; any other answer may hide a write.
 */
function routeRefusal(status: number, body: unknown, sent: boolean): ReferenceWriteOutcome {
  if (sent) return statedRefusal(status, body) ?? outcome('outcome_unknown')
  // The issue writes nothing, whatever it answers.
  switch (status) {
    case 400: case 413: return outcome('invalid')
    case 401: return outcome('session_ended')
    case 403: return (isPlainObject(body) && body.status === 'reauthentication_required') || errorText(body) === INVALID_NONCE ? outcome('reauthentication_required') : outcome('invalid')
    case 409: return isPlainObject(body) && body.status === 'conflict' ? outcome('conflict') : outcome('unavailable')
    case 503: return errorText(body) === PAUSED ? outcome('paused') : outcome('unavailable')
    default: return outcome('unavailable')
  }
}

/** The body's bytes, serialized once; null when it cannot be serialized or is too large to send. */
export function referenceWriteBytes<O extends ReferenceWriteOperation>(body: ReferenceWriteBodies[O]): Uint8Array<ArrayBuffer> | null {
  let text: string
  try { text = JSON.stringify(body) } catch { return null }
  if (typeof text !== 'string') return null
  const bytes = new TextEncoder().encode(text)
  return bytes.byteLength <= REFERENCE_WRITE_MAX_BYTES ? bytes : null
}

/**
 * Re-authenticate with `password`, issue a nonce for `body`, then write it through `operation`'s route. Never throws,
 * never retries. `dependencies` is a test seam; the pages pass nothing.
 */
export async function referenceWrite<O extends ReferenceWriteOperation>(operation: O, body: ReferenceWriteBodies[O], password: string, dependencies: ReferenceWriteDependencies = DEFAULT_DEPENDENCIES): Promise<ReferenceWriteOutcome> {
  const path = REFERENCE_WRITE_PATHS[operation]
  // Serialized once: the issue and the write carry these same bytes.
  const bytes = referenceWriteBytes<O>(body)
  if (!bytes || typeof password !== 'string' || password === '') return outcome('invalid')

  // 1. The fresh re-authentication; the answer's Set-Cookie rotates the session for the two requests that follow.
  const login = await send(dependencies, REAUTH_PATH, { 'content-type': REFERENCE_WRITE_CONTENT_TYPE }, JSON.stringify({ password }))
  if (!login) return outcome('network')
  if (login.status !== 200) return reauthRefusal(login.status, await jsonOf(login))

  // 2. The nonce, for this path and these bytes. The issue writes nothing, whatever it answers.
  const issuedAt = dependencies.now()
  const issued = await send(dependencies, path, { 'content-type': REFERENCE_WRITE_CONTENT_TYPE, 'x-djs-nonce-issue': '1' }, bytes)
  if (!issued) return outcome('network')
  const issue = await jsonOf(issued)
  if (issued.status !== 200) return routeRefusal(issued.status, issue, false)
  const nonce = isPlainObject(issue) && typeof issue.nonce === 'string' && issue.nonce !== '' ? issue.nonce : null
  if (nonce === null) return outcome('unavailable')
  // Too late to be sure the nonce still lives: not sent, so nothing is written.
  if (dependencies.now() - issuedAt >= NONCE_SEND_WINDOW_MS) return outcome('unavailable')

  // 3. The write, with the byte-identical body. From here on, silence is never read as « nothing written ».
  const written = await send(dependencies, path, { 'content-type': REFERENCE_WRITE_CONTENT_TYPE, 'x-djs-nonce': nonce }, bytes)
  if (!written) return outcome('outcome_unknown')
  const answer = await jsonOf(written)
  if (written.status === 200) {
    return isPlainObject(answer) && answer.status === 'saved' && isId(answer.id) ? Object.freeze({ status: 'saved', id: answer.id }) : outcome('outcome_unknown')
  }
  return routeRefusal(written.status, answer, true)
}
