// The Manager's collection create, rename/publish and delete, run by
// the native collection writes (src/server/modules/collections/collection-writes.ts)
// in-process, on the Manager's native provider (./native-database.ts).
//
// The routes have no other write path. Where native writes are not active
// (nativeWriteMode, src/cms/runtime-boundary.ts: anything but local development
// or a marked disposable test database) there is no provider, and the routes
// answer a fixed 503.
//
// Answers. The request bodies, success bodies and statuses are those of the
// Payload routes; each native write's reason maps to the text the Manager gave
// for the same refusal.
// Choices where Payload had no answer:
// - `collection-busy` (a lock wait past 5 s, nothing written): 409 with the
//   route's own "try again" text;
// - a statement the Manager's database role may not run (42501, rolled back,
//   nothing written): 409 "not enabled yet";
// - no provider, or a connection refused before any statement (identity policy,
//   connect failure): 503 "temporarily unavailable";
// - `outcome-unknown` (COMMIT sent, no trustworthy answer), or any error that
//   is not a NativeOperationError: 503 with a text the client deliberately does
//   not recognize, so it shows "change not confirmed, reload before retrying",
//   never a success and never a safe-to-retry refusal.
// No answer or log carries SQL, a SQLSTATE, a value, a stack or a path: the
// texts are the constants below, and logs are static event names.
import { ownerPrincipalFrom, type OwnerPrincipal } from '../server/auth/owner-principal'
import type { ConnectionProvider } from '../server/db/connection'
import { TRANSACTION_REASONS } from '../server/db/transaction'
import {
  COLLECTION_INPUT_REASONS, COLLECTION_WRITE_REASONS, createCollectionNative, deleteCollectionNative, updateCollectionNative,
} from '../server/modules/collections/collection-writes'
import { NativeOperationError } from '../server/security/native-error'
import type { CollectionCreate, CollectionUpdate } from './collection-input'
import { invalidFields, jsonError } from './manager-route'
import { managerNativeProvider } from './native-database'
import { managerGeneration } from './runtime-generation'

export type CollectionWriteKind = 'create' | 'update' | 'delete'

/** Where the provider comes from: the Manager's own in the routes; a test passes another. */
export type ProviderSource = () => Promise<ConnectionProvider | null>

const I = COLLECTION_INPUT_REASONS
const W = COLLECTION_WRITE_REASONS
const T = TRANSACTION_REASONS

/** Every text these writes answer with, besides the shared `invalidFields`. */
export const COLLECTION_WRITE_MESSAGES = Object.freeze({
  signIn: 'Sign in as the owner',
  invalidCollection: 'Invalid collection',
  notFound: 'Collection not found',
  frenchName: 'French collection name is required',
  arabicName: 'Arabic collection name is required',
  nameLength: 'Collection names are limited to 120 characters',
  identifierFormat: 'Use a lowercase identifier with hyphens (120 characters maximum)',
  identifierImmutable: 'Identifier cannot change',
  identifierTaken: 'This identifier is already used by another collection',
  inUse: 'This collection is used by a product',
  saveFailed: 'Unable to save the collection. Please try again or contact support.',
  deleteFailed: 'Unable to delete the collection. Please try again or contact support.',
  saveNotEnabled: 'Collection changes are not enabled yet',
  deleteNotEnabled: 'Collection deletion is not enabled yet',
  unavailable: 'The Manager is temporarily unavailable. Please try again.',
  // Deliberately absent from the client's recognized messages (src/components/manager/collection-requests.ts).
  outcomeUnknown: 'The outcome of this change is unknown. Reload the page before trying again.',
})
const M = COLLECTION_WRITE_MESSAGES

function refusal(error: string, status: number): Response {
  return jsonError(error, status)
}

function failed(kind: CollectionWriteKind, status: number, error: string, outcome: string): Response {
  // A static event: the operation kind and outcome come from fixed sets.
  console.error(`Manager collection ${kind} failed: ${outcome}`)
  return jsonError(error, status)
}

/** The answer for a refusal reason (categories invalid, not-found, conflict: nothing was written). */
function reasonAnswer(kind: CollectionWriteKind, reason: string | null): Response {
  switch (reason) {
    case I['collection-name-fr-required']: return refusal(M.frenchName, 400)
    case I['collection-name-ar-required']: return refusal(M.arabicName, 400)
    case I['collection-name-too-long']: return refusal(M.nameLength, 400)
    case I['collection-identifier-format']: return refusal(M.identifierFormat, 400)
    case I['collection-identifier-immutable']: return refusal(M.identifierImmutable, 400)
    case I['collection-id-invalid']: return refusal(M.invalidCollection, 400)
    // Unreachable from the routes' parse, which answers first; Payload's validation text otherwise.
    case I['collection-arguments']: return refusal(invalidFields, 400)
    case W['collection-identifier-taken']: return refusal(M.identifierTaken, 400)
    // A writer without 207209 committed the identifier in between, or a draft carries another's: Payload's validation answer.
    case W['collection-identifier-conflict']: return refusal(invalidFields, 400)
    case W['collection-fields-invalid']: return refusal(invalidFields, 400)
    case W['collection-in-use']: return refusal(M.inUse, 400)
    // The Payload routes answered 400 for a rename (the service's rule) and 404 for a delete (the route's own read).
    case W['collection-not-found']: return refusal(M.notFound, kind === 'delete' ? 404 : 400)
    case W['collection-busy']: return refusal(kind === 'delete' ? M.deleteFailed : M.saveFailed, 409)
    default: return failed(kind, 500, kind === 'delete' ? M.deleteFailed : M.saveFailed, 'unexpected refusal')
  }
}

/** The HTTP answer for a failed native collection write. */
export function collectionWriteFailure(kind: CollectionWriteKind, error: unknown): Response {
  const failedText = kind === 'delete' ? M.deleteFailed : M.saveFailed
  // The native writes throw only NativeOperationError; anything else says nothing about the write.
  if (!(error instanceof NativeOperationError)) return failed(kind, 503, M.outcomeUnknown, 'outcome unknown')
  switch (error.category) {
    case 'forbidden':
    case 'unauthenticated':
      return refusal(M.signIn, 401)
    case 'invalid':
    case 'not-found':
    case 'conflict':
      return reasonAnswer(kind, error.reason)
    case 'unreadable':
      // Thrown inside the transaction, which was rolled back.
      return failed(kind, 500, failedText, 'rolled back')
    case 'unavailable':
      if (error.reason === T['outcome-unknown']) return failed(kind, 503, M.outcomeUnknown, 'outcome unknown')
      if (error.reason === T['rolled-back']) {
        if (error.sqlState === '42501') return failed(kind, 409, kind === 'delete' ? M.deleteNotEnabled : M.saveNotEnabled, 'not permitted for the database role')
        return failed(kind, 500, failedText, 'rolled back')
      }
      // Programming errors inside the transaction: rolled back.
      if (error.reason === T['transaction-closed'] || error.reason === T['statement-refused'] || error.reason === T['transaction-options']) return failed(kind, 500, failedText, 'rolled back')
      // No connection, a connection the identity policy refused, or BEGIN failed: nothing was sent.
      return failed(kind, 503, M.unavailable, 'database unavailable')
  }
  return failed(kind, 503, M.outcomeUnknown, 'outcome unknown')
}

async function run(
  kind: CollectionWriteKind, user: unknown, source: ProviderSource, status: number,
  write: (provider: ConnectionProvider, principal: OwnerPrincipal) => Promise<{ id: number }>,
): Promise<Response> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) return refusal(M.signIn, 401)
  let provider: ConnectionProvider | null
  try {
    provider = await source()
  } catch {
    provider = null
  }
  if (!provider) return failed(kind, 503, M.unavailable, 'database unavailable')
  let id: number
  try {
    ({ id } = await write(provider, principal))
  } catch (error) {
    return collectionWriteFailure(kind, error)
  }
  return Response.json({ id }, { status, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * POST /manager/api/collections, after the route's origin, owner and body checks: 201 `{ id }`. The write locks
 * the owner and the request's session first, in its own transaction; a session it cannot confirm refuses it.
 */
export function createCollectionWrite(user: unknown, input: CollectionCreate, source: ProviderSource = managerNativeProvider): Promise<Response> {
  return run('create', user, source, 201, async (provider, principal) => createCollectionNative(provider, principal, input, { sessionId: sessionIdOf(user), generation: await managerGeneration() }))
}

/** PUT /manager/api/collections/:id: 200 `{ id }`. A published collection stays published. The session is locked as for the create. */
export function updateCollectionWrite(user: unknown, id: number, input: CollectionUpdate, source: ProviderSource = managerNativeProvider): Promise<Response> {
  return run('update', user, source, 200, async (provider, principal) => updateCollectionNative(provider, principal, id, input, { sessionId: sessionIdOf(user), generation: await managerGeneration() }))
}

/**
 * The `users_sessions` id the request authenticated (`OwnerUser._sid`, src/cms/native-auth.ts), read as an own
 * data property only; undefined when there is none.
 */
function sessionIdOf(user: unknown): string | undefined {
  if (typeof user !== 'object' || user === null) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(user, '_sid')
  return descriptor && 'value' in descriptor && typeof descriptor.value === 'string' ? descriptor.value : undefined
}

/**
 * DELETE /manager/api/collections/:id: 200 `{ id }`; refused while any product or retained version names it. Where
 * the reviewed delete is installed (database/v3/profile/08-040-collection-delete.sql) it is the only
 * path, and it checks this session, locked, in its transaction: the session id goes with the request. Its refusals keep
 * their answers: in use 400, missing 404, a session it cannot confirm 401; 409 "not enabled yet" stays for a
 * statement the database role may not run (42501).
 */
export function deleteCollectionWrite(user: unknown, id: number, source: ProviderSource = managerNativeProvider): Promise<Response> {
  return run('delete', user, source, 200, async (provider, principal) => deleteCollectionNative(provider, principal, id, { sessionId: sessionIdOf(user), generation: await managerGeneration() }))
}
