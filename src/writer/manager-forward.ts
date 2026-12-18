// The Manager's single entry point for product writes. Every product operation runs in the Manager's own process, in one
// transaction, under the database's product hold (src/writer/v3-operations.ts): the hold is a SECURITY DEFINER function
// that checks the owner's session is still live and applies the per-session and per-owner rate limits before any write.
//
// The caller (a Manager route) has already checked the trusted origin and the owner's session. This module builds the
// operation's envelope `{ version: 1, operation, ownerId, operationId, ...fields }`, checks it like a wire request (size
// cap, exact keys), runs it, and reads the outcome strictly. It never retries: a lost outcome is 'unconfirmed', never a
// success and never a refusal; the client retries with the same operation id, and the idempotency receipt answers.
import { runtimeSettings } from '../cms/credential-store'
import { cookieSessionOf } from '../cms/native-auth'
import { managerDatabase } from '../cms/native-database'
import { databaseAuthority, nativeWriteMode } from '../cms/runtime-boundary'
import { hasExactKeys, type WriterSession } from './product-operations'
import { runV3ProductOperation, v3ProductOperation, V3_RATE_LIMITED } from './v3-operations'

/** Every product operation a Manager route may run (product.createDraft has its own entry, manager-create.ts). */
export const MANAGER_PRODUCT_OPERATIONS = ['product.saveDraft', 'product.publish', 'product.hide', 'product.deleteDraft', 'product.restoreVersion', 'product.moveToCollection',
  'product.activateCalculatedPrice'] as const
export type ManagerProductOperation = (typeof MANAGER_PRODUCT_OPERATIONS)[number]

/** Product writes run in this process, under the database's product hold. */
export const V3_IN_PROCESS = Object.freeze({ inProcess: 'v3' as const })
export type WriterSettings = typeof V3_IN_PROCESS

/** An operation's envelope cap, in bytes of JSON. */
export const MAX_WRITER_BODY = 32_768

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const OWNER_ID = /^[1-9]\d{0,9}$/
/** A refusal's reason: lowercase words joined by hyphens. */
const REASON = /^[a-z]+(-[a-z]+)*$/
/** A refusal's detail code (product-operations.ts WriterRefusal): lowercase words joined by underscores, at most 16. */
const DETAIL = /^[a-z]+(_[a-z]+)*$/
/** Envelope keys a route may not set through `fields`. */
const RESERVED = new Set(['version', 'operation', 'ownerId', 'operationId'])

/**
 * An operation's outcome, read strictly:
 * - 'done': 200 with a version 1 body;
 * - 'refused': 409 with a rule reason (and, for some, its fixed detail codes); nothing was written;
 * - 'not-found', 'forbidden', 'invalid': 404, 403, 400; nothing was written;
 * - 'busy': 503 'busy', a lock wait ran out; nothing was written;
 * - 'unavailable': nothing was written (the database could not be reached before the operation started);
 * - 'unconfirmed': the outcome is not known (lost or unreadable answer, 'outcome-unknown', 'operation-outcome-pending').
 *   Never a success;
 * - 'rate-limited': the product hold refused the operation over its rate limits; nothing was written.
 */
export type WriterAnswer =
  | { readonly kind: 'done'; readonly body: Readonly<Record<string, unknown>> }
  | { readonly kind: 'refused'; readonly reason: string; readonly details?: readonly string[] }
  | { readonly kind: 'rate-limited'; readonly retryAfter: number | null }
  | { readonly kind: 'not-found' | 'forbidden' | 'invalid' | 'busy' | 'unavailable' | 'unconfirmed' }

const answer = (kind: 'not-found' | 'forbidden' | 'invalid' | 'busy' | 'unavailable' | 'unconfirmed'): WriterAnswer => ({ kind })

/** The write settings in this runtime, or null when product writes are unavailable here (storefront, or no database authority). */
export function managerWriterSettings(env: Record<string, string | undefined> = runtimeSettings()): WriterSettings | null {
  if (env.DJS_RUNTIME_IDENTITY !== 'manager' || nativeWriteMode(env) === null) return null
  return databaseAuthority(env) === 'v3' ? V3_IN_PROCESS : null
}

/** True for a UUID v4 in lowercase, the operation id format. */
export function isOperationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value)
}

/** An own data property's value, never a getter's. */
function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

/** Reads an operation's outcome. Only the status and the documented fields are trusted. */
function readAnswer(status: number, body: unknown): WriterAnswer {
  const object = plainObject(body) ? body : null
  if (status === 200) return object && ownData(object, 'version') === 1 ? { kind: 'done', body: object } : answer('unconfirmed')
  if (status === 409) {
    const reason = object ? ownData(object, 'reason') : undefined
    if (typeof reason !== 'string' || reason.length > 64 || !REASON.test(reason) || ownData(object!, 'error') !== 'Operation refused') return answer('unavailable')
    if (!Object.hasOwn(object!, 'details')) return { kind: 'refused', reason }
    const details = ownData(object!, 'details')
    return Array.isArray(details) && details.length <= 16 && details.every((detail) => typeof detail === 'string' && detail.length <= 64 && DETAIL.test(detail))
      ? { kind: 'refused', reason, details: Object.freeze([...details] as string[]) } : answer('unavailable')
  }
  if (status === 404) return answer('not-found')
  if (status === 403) return answer('forbidden')
  if (status === 400 || status === 413) return answer('invalid')
  if (status === 401 || status === 415) return answer('unavailable')
  if (status === 503 && object) {
    const reason = ownData(object, 'reason')
    if (reason === 'busy') return answer('busy')
    if (reason === undefined && !Object.hasOwn(object, 'reason') && ownData(object, 'error') === 'Writer unavailable') return answer('unavailable')
  }
  return answer('unconfirmed')
}

/**
 * The owner and session the request's session cookie names (src/cms/native-auth.ts cookieSessionOf), when they are the
 * route's authenticated owner `ownerId`; null otherwise (403, nothing runs). The product hold then requires that session
 * to be live, under its lock.
 */
export function v3SessionOf(cookie: string | null, ownerId: string): WriterSession | null {
  if (!OWNER_ID.test(ownerId)) return null
  const claims = cookieSessionOf(cookie)
  return claims && claims.userId === Number(ownerId) ? Object.freeze({ ownerId: claims.userId, sessionId: claims.sessionId }) : null
}

/** True where product writes and creation run in this process. */
export function v3InProcess(env: Record<string, string | undefined> = runtimeSettings()): boolean {
  return managerWriterSettings(env) === V3_IN_PROCESS
}

/**
 * Runs one product operation for the authenticated owner `ownerId`. `fields` are the operation's body fields; the
 * envelope's own keys are refused there. Never throws.
 */
export async function forwardProductOperation(
  request: { readonly headers: Pick<Headers, 'get'> },
  settings: WriterSettings,
  ownerId: string,
  operation: ManagerProductOperation,
  operationId: string,
  fields: Readonly<Record<string, unknown>>,
): Promise<WriterAnswer> {
  if (!(MANAGER_PRODUCT_OPERATIONS as readonly string[]).includes(operation) || !OWNER_ID.test(ownerId) || !isOperationId(operationId)
    || Object.keys(fields).some((key) => RESERVED.has(key))) return answer('invalid')
  if (settings !== V3_IN_PROCESS) return answer('unavailable')
  const session = v3SessionOf(request.headers.get('cookie'), ownerId)
  if (!session) return answer('forbidden')
  let body: Record<string, unknown>
  try {
    const text = JSON.stringify({ version: 1, operation, ownerId, operationId, ...fields })
    if (Buffer.byteLength(text, 'utf8') > MAX_WRITER_BODY) return answer('invalid')
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    return answer('invalid')
  }
  const product = v3ProductOperation(operation)
  if (!product || !hasExactKeys(body, product)) return answer('invalid')
  let provider: Awaited<ReturnType<typeof managerDatabase>>
  try { provider = await managerDatabase() } catch { return answer('unavailable') }
  const result = await runV3ProductOperation(provider, product, body, session)
  if (result.status === V3_RATE_LIMITED.status) return { kind: 'rate-limited', retryAfter: null }
  return readAnswer(result.status, result.body)
}
