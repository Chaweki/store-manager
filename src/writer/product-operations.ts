// The shared contract of the product operations (src/writer/operations/), run by the Manager's in-process runner
// (src/writer/v3-operations.ts) under the database's product hold.
//
// - `ProductOperation`: one operation (`product.<name>`), its exact body keys, the SECURITY DEFINER functions it may
//   call (owned by the NOLOGIN role djs_product_editor), the rule-refusal reasons it may surface, a strict parser, the
//   request values the product hold binds (`grant`), and the SQL it runs;
// - the error mapping: SQLSTATEs of the editor functions to fixed HTTP answers. No database text, value or SQLSTATE
//   reaches a response.
//
// The definer functions check the owner's authority, the operation key and the revision in the database, write, and
// store the receipt, all in one transaction. A lost COMMIT answer is 'outcome-unknown': the client asks
// `product.operationReceipt` with the same operation id, which answers once every operation in flight has ended.


export const PRODUCT_EDITOR = 'djs_product_editor'

/** The owner and session the consumed grant names: the issuer authenticated them, not the writer. */
export type WriterSession = { readonly ownerId: number; readonly sessionId: string }

/**
 * What an operation's grant binds besides the owner, the session, the audience (the operation's wire name)
 * and the operation id: the target (the product, or the collection of a move and its lookup; null for the lookup of
 * one operation), the expected revision (single-product mutations only), and the request, as a SQL expression over
 * `$1`…`$n` with its values. The expression rebuilds, with the same casts as the operation's own statement, the
 * jsonb the protected function computes its fingerprint from (the 0x0 definers of database/v3/profile/): the issuer
 * evaluates it, and any difference refuses the operation, never admits another.
 */
export type GrantBinding = {
  readonly target: number | null
  readonly expectedRevision: string | null
  readonly requestSql: string
  readonly requestValues: readonly unknown[]
}

/** The binding of an operation whose request is the empty object. */
export const EMPTY_REQUEST = Object.freeze({ requestSql: "'{}'::pg_catalog.jsonb", requestValues: Object.freeze([]) as readonly unknown[] })

/**
 * The binding's request expression with its placeholders moved past `offset` fixed arguments, for a statement that passes
 * those arguments first, then `requestValues` (the issuer's djs_grant_issue, the V3 Manager's djs_v3_authority_hold).
 * Throws unless the expression uses exactly $1…$n for its n values.
 */
export function shiftedRequestSql(binding: GrantBinding, offset: number): string {
  const indexes = [...binding.requestSql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]))
  const highest = indexes.length === 0 ? 0 : Math.max(...indexes)
  if (highest !== binding.requestValues.length || indexes.some((index) => index < 1)) throw new Error('Invalid grant binding')
  return binding.requestSql.replace(/\$(\d+)/g, (_, index: string) => `$${Number(index) + offset}`)
}

export type WriterRow = Readonly<Record<string, unknown>>

/** The operation's transaction: constant statement texts, bound values. */
export type WriterTransaction = { query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly WriterRow[] }> }

export type ProductOperation<Args = unknown> = {
  /** Wire name, `product.<camelCase>`. */
  readonly name: string
  /** Body keys besides version, operation, ownerId and operationId: exactly these, all required. */
  readonly fields: readonly string[]
  /** `regprocedure` text of every function `execute` may call, e.g. `public.djs_product_hide(integer,text,uuid,integer,text)`. */
  readonly functions: readonly string[]
  /** DJ006 reason codes `execute` may surface (409 with that reason); any other DJ006 is a 503. */
  readonly reasons: readonly string[]
  /** True for the receipt lookup only: answered 'operation-outcome-pending' while a request with its key is in flight here. */
  readonly lookup?: boolean
  /** Strict parse of the body (its keys were already checked); null is a 400. */
  parse(body: WriterRow): Args | null
  /** Runs in the operation's transaction; returns the JSON body fields of the 200 answer. */
  execute(tx: WriterTransaction, session: WriterSession, operationId: string, args: Args): Promise<Record<string, unknown>>
  /** What this operation's grant binds (the issuer's side of the comparison). */
  grant(args: Args): GrantBinding
}

export type ProductOperationAnswer = { readonly status: number; readonly body: Readonly<Record<string, unknown>> }

/** What `createProductOperations` needs from a `pg` pool client. */
export type WriterClient = {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly WriterRow[]; readonly command?: string | null }>
  release(destroy?: boolean | Error): void
  /**
   * A checked-out `pg` client emits 'error' when its backend ends (terminated, server restart, network loss). With no
   * listener, Node turns that event into an uncaught exception and the writer process exits. The runner listens for
   * the whole time it holds the client, and destroys a client that emitted one.
   */
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}

const NAME = /^product\.[a-z][A-Za-z]{1,47}$/
const FIELD = /^[a-z][A-Za-z]{0,47}$/
const REASON = /^[a-z]+(-[a-z]+)*$/
const SIGNATURE = /^public\.djs_[a-z0-9_]{1,56}\([a-z0-9_, [\]]*\)$/
const RESERVED = new Set(['version', 'operation', 'ownerId', 'operationId'])

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export const OWNER_ID = /^[1-9]\d{0,9}$/
/** The largest owner id the database columns (integer) hold. */
export const MAX_OWNER_ID = 2_147_483_647

/** Thrown inside `execute` when a row does not have the agreed shape: a 503, nothing committed. */
export class WriterContractError extends Error {
  constructor() { super('Unexpected database answer') }
}

/** A detail code of a writer refusal: lowercase words joined by underscores (the calculated-price readiness reason codes). */
const DETAIL = /^[a-z]+(_[a-z]+)*$/
const MAX_DETAILS = 16

/**
 * A rule refusal decided in the writer (the calculated-price evaluator), thrown inside `execute`: the
 * editor functions' DJ006 shape (the runner answers 409 with the reason when the operation lists it, and rolls back),
 * with optional fixed detail codes (never values) that the answer carries as `details`.
 */
export class WriterRefusal extends Error {
  readonly code = 'DJ006'
  readonly details: readonly string[]
  constructor(reason: string, details: readonly string[] = []) {
    super(reason)
    this.details = Object.freeze([...details])
  }
}

/** The detail codes a refusal may carry: fixed codes only, at most 16; anything else is dropped (fail closed: no details). */
function refusalDetails(error: unknown): readonly string[] {
  if (!(error instanceof WriterRefusal)) return []
  const { details } = error
  return details.length <= MAX_DETAILS && details.every((detail) => typeof detail === 'string' && detail.length <= 64 && DETAIL.test(detail)) ? details : []
}

/** Fixed answers. */
const ANSWERS = Object.freeze({
  invalid: { status: 400, body: { error: 'Invalid request' } },
  forbidden: { status: 403, body: { error: 'Forbidden' } },
  notFound: { status: 404, body: { error: 'Not found' } },
  unavailable: { status: 503, body: { error: 'Writer unavailable' } },
})
const refused = (reason: string, details: readonly string[] = []): ProductOperationAnswer => ({
  status: 409, body: details.length > 0 ? { error: 'Operation refused', reason, details: [...details] } : { error: 'Operation refused', reason },
})
const unavailable = (reason: string): ProductOperationAnswer => ({ status: 503, body: { error: 'Writer unavailable', reason } })

/** Maps a failure of an operation's transaction to its fixed answer. `committing`: the failure is the COMMIT's. */
export function answerForFailure(error: unknown, reasons: readonly string[], committing: boolean): ProductOperationAnswer {
  if (committing) return unavailable('outcome-unknown')
  const code = typeof error === 'object' && error !== null && Object.prototype.hasOwnProperty.call(error, 'code') ? (error as { code: unknown }).code : undefined
  const message = typeof error === 'object' && error !== null && Object.prototype.hasOwnProperty.call(error, 'message') ? (error as { message: unknown }).message : undefined
  switch (code) {
    case 'DJ001': return ANSWERS.invalid
    case 'DJ002': return ANSWERS.forbidden
    case 'DJ003': return refused('mutation-key-reused')
    case 'DJ004': return refused('mutation-revision-stale')
    case 'DJ005': return ANSWERS.notFound
    case 'DJ006': return typeof message === 'string' && reasons.includes(message) ? refused(message, refusalDetails(error)) : ANSWERS.unavailable
    case 'DJ008': return unavailable('operation-outcome-pending')
    case '55P03': return unavailable('busy')
    // The grant's consumption. Refused grants are one answer (non-enumerating); fenced is nothing ran.
    case 'DG001': return ANSWERS.invalid
    case 'DG002': return ANSWERS.forbidden
    default: return ANSWERS.unavailable
  }
}

/** Registry checks, at start-up: names, keys, signatures and reasons are fixed literals of the operation modules. */
export function checkOperations(operations: readonly ProductOperation[]): ReadonlyMap<string, ProductOperation> {
  const byName = new Map<string, ProductOperation>()
  for (const operation of operations) {
    // Creation stays with product.createDraft: no second creation path here.
    if (!NAME.test(operation.name) || byName.has(operation.name) || /creat/i.test(operation.name)) throw new Error('Invalid product operation name')
    if (new Set(operation.fields).size !== operation.fields.length || operation.fields.some((field) => !FIELD.test(field) || RESERVED.has(field))) throw new Error('Invalid product operation fields')
    if (operation.functions.length === 0 || operation.functions.some((signature) => !SIGNATURE.test(signature))) throw new Error('Invalid product operation functions')
    if (operation.reasons.some((reason) => !REASON.test(reason) || reason.length > 64)) throw new Error('Invalid product operation reasons')
    if (typeof operation.parse !== 'function' || typeof operation.execute !== 'function' || typeof operation.grant !== 'function') throw new Error('Invalid product operation')
    byName.set(operation.name, operation)
  }
  return byName
}

/** True when the body has exactly the operation's keys plus the four envelope keys. */
export function hasExactKeys(body: WriterRow, operation: ProductOperation): boolean {
  const expected = ['operation', 'operationId', 'ownerId', 'version', ...operation.fields].sort()
  const actual = Object.keys(body).sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

/** The only `proconfig` an editor function may have (see 001, database/v3/profile/02-001-product-editor.sql). */
export const EDITOR_FUNCTION_CONFIG = ['search_path=pg_catalog, pg_temp']

// Identity: this connection is the restricted writer login, assuming nobody, unable to create objects, and with no
// direct privilege on the product state, media, scenes' product order, revisions, the epoch or receipts.
/**
 * The keys of the requests one process is handling (one process; another instance is not covered): `track` marks a key
 * in flight until its release is called (a no-op for the lookup itself), `pending` says whether one is. The receipt
 * lookup answers 'operation-outcome-pending' while its key is in flight. Shared by the writer's runner below and the V3
 * Manager's in-process runner (src/writer/v3-operations.ts).
 */
export function inFlightOperations() {
  const inFlight = new Map<string, number>()
  const keyOf = (ownerId: number, operationId: string) => `${ownerId}:${operationId}`
  return Object.freeze({
    track(operation: ProductOperation, ownerId: number, operationId: string): () => void {
      if (operation.lookup) return () => undefined
      const key = keyOf(ownerId, operationId)
      inFlight.set(key, (inFlight.get(key) ?? 0) + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        const left = (inFlight.get(key) ?? 1) - 1
        if (left <= 0) inFlight.delete(key)
        else inFlight.set(key, left)
      }
    },
    pending(ownerId: number, operationId: string): boolean {
      return inFlight.has(keyOf(ownerId, operationId))
    },
  })
}

/** A timestamptz from pg (a Date) as an exact UTC ISO string; anything else is a contract breach. */
export function isoOf(value: unknown): string | null {
  if (value === null) return null
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new WriterContractError()
  return value.toISOString()
}
