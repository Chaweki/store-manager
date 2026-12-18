import { randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'

import { PROFILE_KINDS, isStoredProfileLabel, type ProfileKind } from '../domain/calculated-price-draft-v2'
import { isRegistryCurrency, type RegistryCurrency } from '../domain/currency-registry'
import { checkRatePair, parseRate } from '../domain/exchange-rate'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import type { ConnectionProvider } from '../server/db/connection'
import type { Queryable } from '../server/db/queryable'
import { withTransaction } from '../server/db/transaction'
import { readExchangeRatesNative, type ExchangeRateRecord } from '../server/modules/pricing-reference/exchange-rates'
import { readRateProfilesNative, type RateProfileRecord } from '../server/modules/pricing-reference/profiles'
import { readIncrements, readStoreRulesNative, type StoreIncrements, type StoreRulesRevisionRecord } from '../server/modules/pricing-reference/store-rules'
import { NativeOperationError, nativeReasons, sqlStateOf, type NativeReason } from '../server/security/native-error'
import { databaseSessionFreshness } from './calculated-price-approvals'
import type { ManagerDatabase } from './manager-database'
import { managerJsonNonce } from './manager-json-nonce'
import { managerLogger } from './manager-logger'
import { checkedOwnerSession, jsonError } from './manager-route'
import type { OwnerSession } from './native-auth'
import { isTrustedOrigin } from './origin'
import { databaseAuthority, type DatabaseAuthority } from './runtime-boundary'

// « Profiles, rates and store rules » · the owner's four reference-data writes, each through its bound V3 hold and its
// pricing definer only:
//
// | Operation                 | Route (POST)                                   | Hold audience                  | Definer                     |
// |---------------------------|------------------------------------------------|--------------------------------|-----------------------------|
// | create a rate source      | /manager/api/pricing/rate-sources              | pricing.createRateProfile      | djs_r29_profile_create      |
// | deactivate a rate source  | /manager/api/pricing/rate-sources/deactivation | pricing.deactivateRateProfile  | djs_r29_profile_deactivate  |
// | set a rate                | /manager/api/pricing/rates                     | pricing.setExchangeRate        | djs_r29_rate_set            |
// | set the store rounding    | /manager/api/pricing/store-rules               | pricing.setStoreRules          | djs_r29_store_rules_set     |
//
// Each request, in this order:
// 1. a trusted origin (403); the V3 authority, else 503 « Unavailable » with nothing issued or consumed (the
//    multi-currency pricing runs on the V3 profile only); the checked owner session (401);
// 2. the JSON nonce (src/cms/manager-json-nonce.ts): the body's rules and the operation's strict schema below, then either
//    the issue (one statement, answered at once: no hold, no business transaction, no definer), or the consumption,
//    committed on its own before anything else runs; only `valid` continues;
// 3. ONE transaction, READ COMMITTED read-write (withTransaction, its checked COMMIT):
//    1. `djs_v3_authority_hold(owner, session, audience, operation id, target, NULL, request)`: the gate, the owner and
//       the session FOR SHARE, the limits, one hold bound to this kind, target and canonical request, which the definer
//       recomputes from its own validated arguments (the chain head the owner saw is inside the request);
//    2. the authentication freshness rule on the same connection, on the database's clock (SESSION_FRESHNESS_SQL,
//       imported from the approvals): signed in at most 5 minutes before; otherwise ROLLBACK, `reauthentication_required`;
//    3. exactly one definer call; it applies the hold once, locks and compares the chain head (DR004), inserts;
//    4. the checked COMMIT;
// 4. 200 with the relevant history read back (profiles, rates or store rules).
//
// The body is validated here with the definers' own rules (the definer checks again): a request that the database
// would refuse as DR001 never reaches it. What the checks prove is the application's contract: the database credential
// can still take a hold and call a definer without any nonce or freshness (known limitation L-1; never cited as browser
// proof). Errors are fixed texts and codes that echo no input; logs name the outcome only.

// ---- The four operations ----------------------------------------------------------------------------------------------

export type PricingReferenceOperation = 'rate-profile-create' | 'rate-profile-deactivate' | 'exchange-rate-set' | 'store-rules-set'

/** The history a successful write reads back. */
export type PricingReferenceHistoryKind = 'profiles' | 'rates' | 'storeRules'

export interface PricingReferenceOperationSpec {
  /** The V3 hold's audience, mapped by `djs_grant_kind` to the definer's kind (080). */
  readonly audience: string
  /** The route's exact path: the nonce binds it. */
  readonly path: string
  readonly history: PricingReferenceHistoryKind
}

export const PRICING_REFERENCE_OPERATIONS: Readonly<Record<PricingReferenceOperation, PricingReferenceOperationSpec>> = Object.freeze({
  'rate-profile-create': Object.freeze({ audience: 'pricing.createRateProfile', path: '/manager/api/pricing/rate-sources', history: 'profiles' }),
  'rate-profile-deactivate': Object.freeze({ audience: 'pricing.deactivateRateProfile', path: '/manager/api/pricing/rate-sources/deactivation', history: 'profiles' }),
  'exchange-rate-set': Object.freeze({ audience: 'pricing.setExchangeRate', path: '/manager/api/pricing/rates', history: 'rates' }),
  'store-rules-set': Object.freeze({ audience: 'pricing.setStoreRules', path: '/manager/api/pricing/store-rules', history: 'storeRules' }),
} as const)

export type RateProfileCreateInput = { readonly operation: 'rate-profile-create'; readonly kind: ProfileKind; readonly label: string }
export type RateProfileDeactivateInput = { readonly operation: 'rate-profile-deactivate'; readonly profile: number }
export type ExchangeRateSetInput = {
  readonly operation: 'exchange-rate-set'
  readonly profile: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  /** The canonical stored form, exactly 10 decimals (`rateText`). */
  readonly rate: string
  /** The chain head the owner saw: both null for a first entry. */
  readonly expectedActive: number | null
  readonly expectedRevision: number | null
}
export type StoreRulesSetInput = {
  readonly operation: 'store-rules-set'
  readonly increments: StoreIncrements
  /** The active revision the owner saw: both null for the first one. */
  readonly expectedActive: number | null
  readonly expectedRevision: number | null
}
export type PricingReferenceInput = RateProfileCreateInput | RateProfileDeactivateInput | ExchangeRateSetInput | StoreRulesSetInput

// ---- Strict request schemas (the definers' rules, 080) ----------------------------------------------------------------

const MAX_INT4 = 2_147_483_647

type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Exactly these keys: none missing, none extra. */
function exactly(value: unknown, keys: readonly string[]): value is Fields {
  if (!isPlainObject(value)) return false
  const present = Object.keys(value)
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_INT4
}

/** The expected chain head: both null (a first entry), or an id and a revision, as the definers require. */
function expectedHead(value: Fields): { readonly expectedActive: number | null; readonly expectedRevision: number | null } | null {
  const { expectedActive, expectedRevision } = value
  if (expectedActive === null && expectedRevision === null) return { expectedActive: null, expectedRevision: null }
  return isId(expectedActive) && isId(expectedRevision) ? { expectedActive, expectedRevision } : null
}

/**
 * The operation's strict body, validated with its definer's rules (080), or null. Nothing is normalized: a label must
 * already be in its stored form (NFC, trimmed, no control or format character, at most 256 UTF-16 code units:
 * `isStoredProfileLabel`, src/domain/calculated-price-draft-v2.ts), and a rate in its canonical form (exactly 10 decimals
 * in (0, 10^9]: `parseRate`, src/domain/exchange-rate.ts). The dialog normalizes before it serializes the body once.
 */
export function parsePricingReferenceRequest(operation: PricingReferenceOperation, body: unknown): PricingReferenceInput | null {
  switch (operation) {
    case 'rate-profile-create': {
      if (!exactly(body, ['kind', 'label'])) return null
      const { kind, label } = body
      if (typeof kind !== 'string' || !(PROFILE_KINDS as readonly string[]).includes(kind) || !isStoredProfileLabel(label)) return null
      return Object.freeze({ operation, kind: kind as ProfileKind, label })
    }
    case 'rate-profile-deactivate': {
      if (!exactly(body, ['profile']) || !isId(body.profile)) return null
      return Object.freeze({ operation, profile: body.profile })
    }
    case 'exchange-rate-set': {
      if (!exactly(body, ['profile', 'base', 'quote', 'rate', 'expectedActive', 'expectedRevision'])) return null
      const { profile, base, quote, rate } = body
      const head = expectedHead(body)
      const parsed = parseRate(rate)
      if (!isId(profile) || !isRegistryCurrency(base) || !isRegistryCurrency(quote) || !checkRatePair(base, quote).ok || !parsed.ok || parsed.canonical !== rate || !head) return null
      return Object.freeze({ operation, profile, base, quote, rate: parsed.canonical, ...head })
    }
    case 'store-rules-set': {
      if (!exactly(body, ['increments', 'expectedActive', 'expectedRevision'])) return null
      const increments = readIncrements(body.increments)
      const head = expectedHead(body)
      if (!increments || !head) return null
      return Object.freeze({ operation, increments, ...head })
    }
    default:
      return null
  }
}

// ---- The canonical hold and the definer call --------------------------------------------------------------------------

/**
 * The bound hold: target NULL for a creation and the store rules, the profile for a deactivation and a rate;
 * never an expected revision (the chain head is in the request). `$6` is the canonical request, exactly the object the
 * definer rebuilds with `jsonb_build_object` from its own arguments, so the two fingerprints are equal.
 */
export const PRICING_HOLD_SQL = 'SELECT public.djs_v3_authority_hold($1::integer, $2::text, $3::text, $4::uuid, $5::integer, NULL::text, $6::jsonb)'
export const RATE_PROFILE_CREATE_SQL = 'SELECT public.djs_r29_profile_create($1::integer, $2::text, $3::uuid, $4::text, $5::text) AS id'
export const RATE_PROFILE_DEACTIVATE_SQL = 'SELECT public.djs_r29_profile_deactivate($1::integer, $2::text, $3::uuid, $4::integer) AS id'
export const EXCHANGE_RATE_SET_SQL = 'SELECT public.djs_r29_rate_set($1::integer, $2::text, $3::uuid, $4::integer, $5::text, $6::text, $7::text, $8::integer, $9::integer) AS id'
export const STORE_RULES_SET_SQL = 'SELECT public.djs_r29_store_rules_set($1::integer, $2::text, $3::uuid, $4::jsonb, $5::integer, $6::integer) AS id'

export interface PricingHold {
  readonly audience: string
  readonly target: number | null
  /** The canonical request, as the definer's `jsonb_build_object` names its fields. */
  readonly request: Readonly<Record<string, unknown>>
}

export function pricingHoldOf(input: PricingReferenceInput): PricingHold {
  const { audience } = PRICING_REFERENCE_OPERATIONS[input.operation]
  switch (input.operation) {
    case 'rate-profile-create': return { audience, target: null, request: { kind: input.kind, label: input.label } }
    case 'rate-profile-deactivate': return { audience, target: input.profile, request: { profile: input.profile } }
    case 'exchange-rate-set':
      return {
        audience, target: input.profile,
        request: { profile: input.profile, base: input.base, quote: input.quote, rate: input.rate, expectedActive: input.expectedActive, expectedRevision: input.expectedRevision },
      }
    case 'store-rules-set': return { audience, target: null, request: { increments: input.increments, expectedActive: input.expectedActive, expectedRevision: input.expectedRevision } }
  }
}

/** The owner and session the request authenticated (users.id, users_sessions.id), as the hold and the nonce bind them. */
export type PricingWriteOwner = { readonly ownerId: number; readonly sessionId: string }

export function pricingDefinerCall(input: PricingReferenceInput, owner: PricingWriteOwner, operationId: string): { readonly text: string; readonly values: unknown[] } {
  const head = [owner.ownerId, owner.sessionId, operationId]
  switch (input.operation) {
    case 'rate-profile-create': return { text: RATE_PROFILE_CREATE_SQL, values: [...head, input.kind, input.label] }
    case 'rate-profile-deactivate': return { text: RATE_PROFILE_DEACTIVATE_SQL, values: [...head, input.profile] }
    case 'exchange-rate-set':
      return { text: EXCHANGE_RATE_SET_SQL, values: [...head, input.profile, input.base, input.quote, input.rate, input.expectedActive, input.expectedRevision] }
    case 'store-rules-set': return { text: STORE_RULES_SET_SQL, values: [...head, JSON.stringify(input.increments), input.expectedActive, input.expectedRevision] }
  }
}

// ---- The service: one transaction, hold → freshness → definer → checked COMMIT -----------------------------------------

export const PRICING_REFERENCE_WRITE_OPERATION = 'pricing-reference.write'

const R = nativeReasons('pricing-invalid', 'pricing-refused', 'pricing-conflict', 'pricing-paused', 'pricing-not-fresh', 'pricing-failed')

export type PricingReferenceWriteOutcome =
  /** Committed: exactly one write, the new row's (or the deactivated profile's) id. */
  | { readonly status: 'saved'; readonly id: number }
  /** DR001: the definer refused the input. Rolled back. */
  | { readonly status: 'invalid' }
  /** DR002 (the hold did not match), DG001 or DG002 (the hold refused the owner or the session). Rolled back. */
  | { readonly status: 'refused' }
  /** DR004: the chain head moved, the profile is deactivated, or the label is taken. Rolled back. */
  | { readonly status: 'conflict' }
  /** DG007 (the write gate is closed) or DG008 (the 60/session, 300/owner limits). Rolled back. */
  | { readonly status: 'paused' }
  /** Not signed in within 5 minutes, on the database's clock (the freshness rule). Rolled back: no hold applied, no write. */
  | { readonly status: 'reauthentication_required' }
  /** Nothing was written: the transaction never ran, or it rolled back for another reason. */
  | { readonly status: 'unavailable' }
  /** The COMMIT was sent and no trustworthy answer came back: one write or none, never two. */
  | { readonly status: 'outcome_unknown' }

type Refusal = Exclude<PricingReferenceWriteOutcome, { readonly status: 'saved' }>

const REFUSALS: ReadonlyMap<NativeReason, Refusal> = new Map<NativeReason, Refusal>([
  [R['pricing-invalid'], { status: 'invalid' }],
  [R['pricing-refused'], { status: 'refused' }],
  [R['pricing-conflict'], { status: 'conflict' }],
  [R['pricing-paused'], { status: 'paused' }],
  [R['pricing-not-fresh'], { status: 'reauthentication_required' }],
  [R['pricing-failed'], { status: 'unavailable' }],
])

/** A failure inside the transaction, classified by its SQLSTATE, as this module's own error (rethrown after ROLLBACK). */
function refusalOf(error: unknown): NativeOperationError {
  if (error instanceof NativeOperationError && error.operation === PRICING_REFERENCE_WRITE_OPERATION && error.reason !== null && REFUSALS.has(error.reason)) return error
  const state = error instanceof NativeOperationError ? error.sqlState : sqlStateOf(error)
  const own = (category: NativeOperationError['category'], reason: NativeReason) => new NativeOperationError(PRICING_REFERENCE_WRITE_OPERATION, category, state, reason)
  switch (state) {
    case 'DR001': return own('invalid', R['pricing-invalid'])
    case 'DR002': case 'DG001': case 'DG002': return own('unauthenticated', R['pricing-refused'])
    case 'DR004': return own('conflict', R['pricing-conflict'])
    case 'DG007': case 'DG008': return own('unavailable', R['pricing-paused'])
    default: return own('unavailable', R['pricing-failed'])
  }
}

/** The session ids the Manager issues (uuid v4), as the hold's freshness check requires them. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export interface PricingReferenceWriteOptions {
  /** Test seam: the hold's operation id (a v4 UUID). A new random one otherwise. */
  readonly operationId?: string
  /**
   * Test seam (I6): a fixed database time for the freshness check, `$3` of SESSION_FRESHNESS_SQL, as the approvals'
   * `at`. Every production caller passes nothing: the database's `clock_timestamp()`.
   */
  readonly freshnessAt?: Date | null
}

/**
 * One reference-data write for `owner`, after its nonce was consumed (step 3 of the request order above). Never throws.
 * Statements, in this order on one connection: BEGIN (READ COMMITTED, read-write), the bound hold, the freshness check,
 * the one definer call, COMMIT. Any refusal rolls back before COMMIT, so nothing is written.
 */
export async function runPricingReferenceWrite(provider: ConnectionProvider, owner: PricingWriteOwner, input: PricingReferenceInput, options: PricingReferenceWriteOptions = {}): Promise<PricingReferenceWriteOutcome> {
  if (!isId(owner.ownerId) || typeof owner.sessionId !== 'string' || !SESSION_ID.test(owner.sessionId)) return { status: 'refused' }
  const operationId = options.operationId ?? randomUUID()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) return { status: 'unavailable' }
  const hold = pricingHoldOf(input)
  const call = pricingDefinerCall(input, owner, operationId)
  try {
    const id = await withTransaction(provider, PRICING_REFERENCE_WRITE_OPERATION, async (tx) => {
      try {
        // 1. The bound hold, first: gate → owner → session FOR SHARE, the limits, one hold of exactly this request.
        await tx.query(PRICING_HOLD_SQL, [owner.ownerId, owner.sessionId, hold.audience, operationId, hold.target, JSON.stringify(hold.request)])
        // 2. The authentication freshness rule on the same connection, on the database's clock: the session row is the
        //    one the hold locked.
        const freshness = await databaseSessionFreshness(tx, owner.ownerId, owner.sessionId, options.freshnessAt ?? null)
        if (!freshness.fresh) throw new NativeOperationError(PRICING_REFERENCE_WRITE_OPERATION, 'unauthenticated', null, R['pricing-not-fresh'])
        // 3. Exactly one definer call; it answers the row's id.
        const rows = (await tx.query(call.text, call.values)).rows
        const row: unknown = rows.length === 1 ? rows[0] : undefined
        const written = isPlainObject(row) ? row.id : undefined
        // An answer that is not one id is not a success: roll back rather than commit what cannot be confirmed.
        if (!isId(written)) throw new NativeOperationError(PRICING_REFERENCE_WRITE_OPERATION, 'unreadable', null, R['pricing-failed'])
        return written
      } catch (error) {
        throw refusalOf(error)
      }
    }, { isolation: 'read committed', readOnly: false })
    return { status: 'saved', id }
  } catch (error) {
    if (error instanceof NativeOperationError) {
      // Thrown inside the work: COMMIT was never sent, nothing was written.
      const refusal = error.operation === PRICING_REFERENCE_WRITE_OPERATION && error.reason !== null ? REFUSALS.get(error.reason) : undefined
      if (refusal) return refusal
      if (error.reason === 'outcome-unknown') return { status: 'outcome_unknown' }
    }
    // The connection, BEGIN, or a COMMIT known to have rolled back: nothing was written.
    return { status: 'unavailable' }
  }
}

// ---- Reading back, and the answers ------------------------------------------------------------------------------------

export type PricingReferenceHistory =
  | { readonly profiles: readonly RateProfileRecord[] }
  | { readonly rates: readonly ExchangeRateRecord[] }
  | { readonly storeRules: readonly StoreRulesRevisionRecord[] }

/** The history of `kind`, read natively for the session's owner; throws (a NativeOperationError) when it cannot be read. */
export async function readPricingReferenceHistory(db: Queryable, user: unknown, kind: PricingReferenceHistoryKind): Promise<PricingReferenceHistory> {
  const principal = ownerPrincipalFrom(user)
  if (!principal) throw new NativeOperationError(PRICING_REFERENCE_WRITE_OPERATION, 'forbidden')
  switch (kind) {
    case 'profiles': return { profiles: await readRateProfilesNative(db, principal) }
    case 'rates': return { rates: await readExchangeRatesNative(db, principal) }
    case 'storeRules': return { storeRules: await readStoreRulesNative(db, principal) }
  }
}

const noStore = { 'Cache-Control': 'no-store' }
const unconfirmed = 'Unable to confirm the change. Reload the page to check what was recorded.'

/** The answers for every outcome but `saved`. Fixed texts; nothing of the request or the database is echoed. */
export function pricingReferenceAnswer(outcome: Refusal): Response {
  switch (outcome.status) {
    case 'invalid': return jsonError('Invalid request', 400)
    case 'refused': return jsonError('Sign in as the owner', 401)
    case 'conflict': return Response.json({ status: 'conflict' }, { status: 409, headers: noStore })
    case 'paused': return jsonError('Changes are paused; try again later', 503)
    case 'reauthentication_required': return Response.json({ status: 'reauthentication_required' }, { status: 403, headers: noStore })
    case 'unavailable': return jsonError('Unavailable', 503)
    case 'outcome_unknown': return jsonError(unconfirmed, 500)
  }
}

// ---- The route ----------------------------------------------------------------------------------------------------------

export interface PricingReferenceRouteDependencies {
  readonly trustedOrigin: (request: NextRequest) => boolean
  readonly authority: () => DatabaseAuthority | null
  readonly session: () => Promise<OwnerSession | null | Response>
  readonly write: (provider: ManagerDatabase, owner: PricingWriteOwner, input: PricingReferenceInput) => Promise<PricingReferenceWriteOutcome>
  readonly history: (db: ManagerDatabase, user: unknown, kind: PricingReferenceHistoryKind) => Promise<PricingReferenceHistory>
}

const ROUTE_DEPENDENCIES: PricingReferenceRouteDependencies = Object.freeze({
  trustedOrigin: (request: NextRequest) => isTrustedOrigin(request),
  authority: () => databaseAuthority(),
  session: checkedOwnerSession,
  write: (provider: ManagerDatabase, owner: PricingWriteOwner, input: PricingReferenceInput) => runPricingReferenceWrite(provider, owner, input),
  history: readPricingReferenceHistory,
})

/**
 * POST of one of the four routes (the request order above): origin, V3, session, then the JSON nonce (issue and answer,
 * or consume), then the write and the history read back. `dependencies` is a test seam; the routes pass nothing.
 */
export async function pricingReferenceWriteResponse(request: NextRequest, operation: PricingReferenceOperation, dependencies: PricingReferenceRouteDependencies = ROUTE_DEPENDENCIES): Promise<Response> {
  const spec = PRICING_REFERENCE_OPERATIONS[operation]
  try {
    if (!dependencies.trustedOrigin(request)) return jsonError('Invalid origin', 403)
    // The multi-currency pricing runs on the V3 profile only: under V2 nothing is issued, consumed or written.
    if (dependencies.authority() !== 'v3') return jsonError('Unavailable', 503)
    const session = await dependencies.session()
    if (session instanceof Response) return session
    if (!session) return jsonError('Sign in as the owner', 401)
    const { db, user } = session
    const owner: PricingWriteOwner = { ownerId: user.id, sessionId: user._sid }
    const step = await managerJsonNonce(request, spec.path, { db, ...owner }, (value) => parsePricingReferenceRequest(operation, value))
    if (step.kind === 'answer') return step.response
    const outcome = await dependencies.write(db, owner, step.value)
    if (outcome.status !== 'saved') {
      if (outcome.status === 'unavailable') managerLogger().error('Manager pricing reference write unavailable')
      if (outcome.status === 'outcome_unknown') managerLogger().error('Manager pricing reference write outcome unknown')
      return pricingReferenceAnswer(outcome)
    }
    let history: PricingReferenceHistory
    try {
      history = await dependencies.history(db, user, spec.history)
    } catch {
      // The write committed but its history could not be read back: claim nothing.
      managerLogger().error('Manager pricing reference written; history read failed')
      return jsonError(unconfirmed, 500)
    }
    return Response.json({ status: 'saved', id: outcome.id, ...history }, { status: 200, headers: noStore })
  } catch {
    // Unknown outcome: the answer never says whether anything was recorded.
    managerLogger().error('Manager pricing reference write failed')
    return jsonError(unconfirmed, 500)
  }
}
