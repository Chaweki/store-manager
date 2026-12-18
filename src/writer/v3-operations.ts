// The writer's product operations and creation, run in the V3 Manager's own process.
//
// V3 has no writer process, issuer or one-time grant. The Manager runs the SAME operations (src/writer/operations: their
// strict parse, their SQL, the definers they call, their refusal reasons) and the same creation statements (creation.ts)
// on its own provider, as djs_v3_manager (src/cms/native-database.ts), and takes the V3 product hold FIRST in the
// operation's own transaction, in place of consuming a grant:
//   djs_v3_authority_hold(owner, session, audience = the operation's wire name, operation id, target, expected revision,
//   request)
// with the binding the operation itself declares (`grant(args)`, the issuer's side of V2's comparison; creationGrant for a
// creation). The definers then apply that hold to exactly their call (djs_grant_applied/reads/held/moved,
// database/v3/profile/01-session-authority.sql), as they applied V2's grant. One transaction on one connection: the hold, the
// mutation, its receipt and the checked COMMIT (withTransaction, src/server/db/transaction.ts), or nothing.
//
// The caller passes the owner and session: the request's session cookie, read with the Manager's session key as V2's
// issuance assertion read it (src/cms/native-auth.ts cookieSessionOf, called by manager-forward.ts; this file, like the
// rest of src/writer, never holds the session key), naming the route's authenticated owner. The hold then
// requires that session live and its owner active, locked FOR SHARE until COMMIT (a revoked, expired or foreign session is
// refused, DG002), with the write gate open (DG007) and within the 60/session and 300/owner limits per 60 s (DG008).
// Known limitation L-1: the hold does not prove that the caller holds the cookie; a holder of the Manager's database
// credential can take one. V2's isolated-issuer guarantee does not exist here.
//
// The answers are exactly what the writer would have answered over HTTP (`answerForFailure`, a 200 body with version 1,
// 201 for a creation), so the Manager reads them with its existing strict readers (manager-forward.ts, manager-create.ts)
// and the routes and the UI are unchanged. V3 additions: DG007 is the writer's plain 503 (nothing ran); DG008 is 429,
// which the Manager answers as it answers V2's issuer rate limit. A COMMIT whose outcome is not confirmed is
// 'outcome-unknown', as in the writer, never a success.
import type { ConnectionProvider } from '../server/db/connection'
import type { Queryable } from '../server/db/queryable'
import { withTransaction } from '../server/db/transaction'
import { NativeOperationError } from '../server/security/native-error'
import { CREATE_DRAFT_SQL, CREATION_RECEIPT_GRANT, CREATION_RECEIPT_SQL, createdDraftOf, creationGrant, creationValues, type DraftFields } from './creation'
import { mediaFileCheck } from './media-file-check'
import { productOperationsWith } from './operations'
import {
  answerForFailure, checkOperations, inFlightOperations, shiftedRequestSql, UUID_V4,
  type GrantBinding, type ProductOperation, type ProductOperationAnswer, type WriterRow, type WriterSession, type WriterTransaction,
} from './product-operations'

/** The V3 product hold, as `to_regprocedure` names it (database/v3/profile/01-session-authority.sql). */
export const V3_HOLD_FUNCTION = 'public.djs_v3_authority_hold(integer,text,text,uuid,integer,text,jsonb)'

/** The hold statement: six fixed arguments, then the binding's own request expression over $7… (the issuer's shift). */
export function v3HoldStatement(binding: GrantBinding): string {
  return `SELECT public.djs_v3_authority_hold($1::integer, $2::text, $3::text, $4::uuid, $5::integer, $6::text, (${shiftedRequestSql(binding, 6)}))`
}

/** Takes the operation's hold in the caller's open transaction; a refusal is thrown with its SQLSTATE (DG001 … DG008). */
export async function takeV3Hold(tx: Queryable, audience: string, session: WriterSession, operationId: string, binding: GrantBinding): Promise<void> {
  await tx.query(v3HoldStatement(binding), [session.ownerId, session.sessionId, audience, operationId, binding.target, binding.expectedRevision, ...binding.requestValues])
}

type State = { operations?: ReadonlyMap<string, ProductOperation>; flights?: ReturnType<typeof inFlightOperations> }
// One per process (Next compiles each route into its own bundle): the registry and the keys in flight.
const SLOT = Symbol.for('maison-ondaine.v3-product-operations')

function state(): State {
  const holder = globalThis as unknown as Record<symbol, State | undefined>
  holder[SLOT] ??= {}
  return holder[SLOT]
}

/** The registry the writer runs (with the media store's file check, here the Manager's own store), checked once. */
function registry(): ReadonlyMap<string, ProductOperation> {
  const current = state()
  current.operations ??= checkOperations(productOperationsWith({ fileExists: mediaFileCheck() }))
  return current.operations
}

/** The keys of the requests this Manager process is handling (src/writer/product-operations.ts inFlightOperations). */
function flights(): ReturnType<typeof inFlightOperations> {
  const current = state()
  current.flights ??= inFlightOperations()
  return current.flights
}

/** The writer operation of this name, as the V3 Manager runs it. */
export function v3ProductOperation(name: string): ProductOperation | undefined {
  return registry().get(name)
}

const INVALID: ProductOperationAnswer = { status: 400, body: { error: 'Invalid request' } }
const FORBIDDEN: ProductOperationAnswer = { status: 403, body: { error: 'Forbidden' } }
const REFUSED: ProductOperationAnswer = { status: 409, body: { error: 'Operation refused' } }
const UNAVAILABLE: ProductOperationAnswer = { status: 503, body: { error: 'Writer unavailable' } }
const OUTCOME_UNKNOWN: ProductOperationAnswer = { status: 503, body: { error: 'Writer unavailable', reason: 'outcome-unknown' } }
const PENDING: ProductOperationAnswer = { status: 503, body: { error: 'Writer unavailable', reason: 'operation-outcome-pending' } }
/** DG008, the hold's 60/session and 300/owner limits: nothing ran. */
export const V3_RATE_LIMITED: ProductOperationAnswer = Object.freeze({ status: 429, body: Object.freeze({ error: 'Too many changes' }) })

const NO_FAILURE = Symbol('no failure')
const STILL_PENDING = Symbol('pending')

const codeOf = (error: unknown) => typeof error === 'object' && error !== null && Object.prototype.hasOwnProperty.call(error, 'code') ? (error as { code: unknown }).code : undefined

/**
 * withTransaction's own failure, the work having succeeded or never started: a COMMIT it could not confirm (its
 * 'outcome-unknown' or 'rolled-back' at COMMIT) is the writer's 'outcome-unknown'; a connection or BEGIN that failed ran
 * nothing.
 */
function transactionFailure(error: unknown): ProductOperationAnswer {
  return error instanceof NativeOperationError && (error.reason === 'outcome-unknown' || error.reason === 'rolled-back') ? OUTCOME_UNKNOWN : UNAVAILABLE
}

/** The work's statements through withTransaction's handle, typed as the operations take them. */
function writerTransaction(tx: Queryable): WriterTransaction {
  return { query: async (text, values) => ({ rows: (await tx.query(text, values === undefined ? undefined : [...values])).rows as readonly WriterRow[] }) }
}

/**
 * Runs one product operation for `session` on the Manager's provider. `body` is the writer's envelope, already checked
 * for its exact keys, version, owner and operation id (manager-forward.ts, as the writer's server checks it). Never throws.
 */
export async function runV3ProductOperation(provider: ConnectionProvider, operation: ProductOperation, body: WriterRow, session: WriterSession): Promise<ProductOperationAnswer> {
  if (registry().get(operation.name) !== operation) return UNAVAILABLE
  const operationId = body.operationId
  if (typeof operationId !== 'string' || !UUID_V4.test(operationId) || body.ownerId !== String(session.ownerId)) return INVALID
  let args: unknown
  try { args = operation.parse(body) } catch { return INVALID }
  if (args === null || args === undefined) return INVALID
  const tracker = flights()
  // The original request is still here: its outcome is not known yet, whatever the receipts say now.
  if (operation.lookup && tracker.pending(session.ownerId, operationId)) return PENDING
  const release = tracker.track(operation, session.ownerId, operationId)
  let failure: unknown = NO_FAILURE
  try {
    const result = await withTransaction(provider, 'product.v3-operation', async (tx) => {
      try {
        // The hold first, in this transaction (gate → owner → session → limits), bound to exactly this call.
        await takeV3Hold(tx, operation.name, session, operationId, operation.grant(args))
        const answer = await operation.execute(writerTransaction(tx), session, operationId, args)
        // As the writer: a lookup that found nothing while a request with its key is in flight here answers pending.
        if (operation.lookup && answer.found === false && tracker.pending(session.ownerId, operationId)) throw STILL_PENDING
        return answer
      } catch (error) {
        failure = error
        throw error
      }
    })
    return { status: 200, body: { ...result, version: 1 } }
  } catch (error) {
    if (failure === STILL_PENDING) return PENDING
    if (failure !== NO_FAILURE) return codeOf(failure) === 'DG008' ? V3_RATE_LIMITED : answerForFailure(failure, operation.reasons, false)
    return transactionFailure(error)
  } finally {
    release()
  }
}

/**
 * Creation (`input`) or its receipt lookup (`input` null), for `session`, on the Manager's provider: the writer server's
 * answers (201 created, 200 found or not, 409 a slug or key conflict, 403, 400, 503; 429 over the hold's limits).
 * `input` comes from parseCreationFields. Never throws.
 */
export async function runV3Creation(provider: ConnectionProvider, session: WriterSession, input: DraftFields | null, operationId: string): Promise<ProductOperationAnswer> {
  if (!UUID_V4.test(operationId)) return INVALID
  const lookup = input === null
  const owner = String(session.ownerId)
  let failure: unknown = NO_FAILURE
  try {
    const created = await withTransaction(provider, 'product.v3-creation', async (tx) => {
      try {
        await takeV3Hold(tx, lookup ? 'product.creationReceipt' : 'product.createDraft', session, operationId, lookup ? CREATION_RECEIPT_GRANT : creationGrant(input))
        const result = lookup ? await tx.query(CREATION_RECEIPT_SQL, [owner, operationId]) : await tx.query(CREATE_DRAFT_SQL, creationValues(owner, operationId, input))
        return createdDraftOf(result.rows as readonly WriterRow[], lookup)
      } catch (error) {
        failure = error
        throw error
      }
    })
    return lookup ? { status: 200, body: { version: 1, found: created !== null, ...created } } : { status: 201, body: { version: 1, ...created } }
  } catch {
    if (failure === NO_FAILURE) return UNAVAILABLE
    const code = codeOf(failure)
    if (code === '23505') return REFUSED
    if (code === '42501' || code === 'DG002') return FORBIDDEN
    if (code === 'DG001') return INVALID
    if (code === 'DG008') return V3_RATE_LIMITED
    return UNAVAILABLE
  }
}
