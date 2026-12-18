// The evaluator for histories that hold engine v2 records.
//
// The screen's evaluator (src/components/manager/calculated-price-readiness.ts) keeps judging every v1-only history,
// byte for byte. A history with at least one v2 record comes here, on the server only (the approval, the verdict of
// the activation and of the publication). Pure: no database, clock or network; the caller reads the rows and the
// reference state under its locks.
//
// The rules are engine v1's, generalized and re-stated for both engines:
// - the draft history: revisions 1..n, one chain, the newest current, each replaced at its successor's instant;
// - every review, acknowledgement and approval binds one of the product's drafts exactly, of the same engine, with
//   that engine's binding (v1: the USD quote; v2: the quote's currency and amount, and every binding by value);
// - the current draft is re-run with the engine its record names: a v2 draft with `calculatePriceV2` on its stored
//   inputs and bindings, then the result, the evidence and the digest compared. A current v1 draft in a history that
//   also holds v2 records is not assessed here: `unverifiable` (fail closed);
// - the stale reasons of a live v2 approval: the existing ones, plus `rate_changed` (the bound rate entry is no longer
//   its profile's active entry for the pair, as bound), `profile_changed` (the bound profile is deactivated, or not as
//   bound), `store_rounding_changed` (the store's current k for the SELLING currency differs from the bound one; a
//   revision changing another currency's k changes nothing) and `engine_changed` (the engine is outside
//   PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS, the one constant that lists the accepted engines; unreachable while
//   both are in it). `quote_changed` and `store_currency` apply to the stated quote currency and the selling currency,
//   as the multi-currency migration's guards judge them (a legacy quote is USD).
// Every reason is the guards' own condition (the migration's `v2Checks`), so the evaluator never accepts what they
// refuse.

import { canonicalJson, isCalculatedDraftRecord, type CalculatedDraftRecord } from '../../../domain/calculated-price-draft'
import {
  calculationDigestTextV2,
  evidenceOfV2,
  previewOfV2,
  type DraftBindingsV2,
} from '../../../domain/calculated-price-draft-v2'
import type { Karat } from '../../../domain/calculated-pricing'
import { calculatePriceV2, type CalculatedPriceV2, type PricingInputV2 } from '../../../domain/calculated-pricing-v2'
import type { RegistryCurrency } from '../../../domain/currency-registry'
import { isPricingEngineAcceptedForNewApprovals } from '../../../domain/pricing-engine-acceptance'
import { sameSellingFacts, type SellingFacts } from '../../../components/manager/calculated-price-approval-contract'
import {
  APPROVAL_STATEMENT_VERSION_V2,
  approvalStatementTextV2,
  approvalStatementV2,
  type ApprovalStaleReasonV2,
} from '../../../components/manager/calculated-price-approval-contract-v2'
import {
  BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
  MAKING_IDENTITY_KEY,
  MAKING_LINE,
  type OverlapReviewRecord,
} from '../../../components/manager/calculated-price-review-contract'
import type { OverlapReviewState, ReadinessLevel, ReadinessOutcome, SellingPrice } from '../../../components/manager/calculated-price-readiness'
import {
  isEngineV2Record,
  type BasisAcknowledgementEntry,
  type BasisAcknowledgementRecordV2,
  type CalculatedDraftHistoryEntry,
  type CalculatedDraftRecordV2,
  type CalculatedPriceApprovalEntry,
  type CalculatedPriceApprovalRecordV2,
} from './any-engine'

// ---- The reference state the caller reads ------------------------------------------------

/** A gold quote as the multi-currency migration's guards read it: a legacy row is USD, its amount the USD amount. */
export interface QuoteStateV2 {
  readonly id: number
  readonly karat: Karat
  readonly currency: RegistryCurrency
  readonly revision: number
  readonly amountPerGram: string
  readonly superseded: boolean
}

export interface ProfileStateV2 {
  readonly id: number
  readonly kind: string
  readonly label: string
  readonly deactivated: boolean
}

export interface RateEntryStateV2 {
  readonly id: number
  readonly profileId: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  readonly rate: string
  readonly revision: number
  readonly superseded: boolean
}

/** The active store-rules revision: its id, revision and the k it names per currency (a currency it omits has k = 1). */
export interface StoreRulesStateV2 {
  readonly id: number
  readonly revision: number
  readonly increments: Readonly<Partial<Record<RegistryCurrency, number>>>
}

export interface ReferenceStateV2 {
  readonly storeCurrency: string | null
  /** Null when no revision exists (then k = 1 for every currency). */
  readonly storeRules: StoreRulesStateV2 | null
  /** At least the quotes, profiles and rate entries the product's v2 records bind; more is harmless. */
  readonly quotes: readonly QuoteStateV2[]
  readonly profiles: readonly ProfileStateV2[]
  readonly rates: readonly RateEntryStateV2[]
}

/** The store's current k for one currency (1 when the revision names none, or when no revision exists). */
export function currentIncrement(rules: StoreRulesStateV2 | null, currency: RegistryCurrency): number {
  return rules?.increments[currency] ?? 1
}

// ---- Bindings against the live state (the migration's `v2Checks`) -------------------------

/** The bound quote is active and exactly as bound; in direct mode its currency is the selling currency. */
export function quoteHolds(bindings: DraftBindingsV2, sellingCurrency: RegistryCurrency, mode: 'direct' | 'converted', reference: ReferenceStateV2): boolean {
  const bound = bindings.quote
  const quote = reference.quotes.find((each) => each.id === bound.quoteId)
  return quote !== undefined && !quote.superseded && quote.karat === bound.karat && quote.currency === bound.currency && quote.revision === bound.revision
    && quote.amountPerGram === bound.amountPerGram && (mode !== 'direct' || quote.currency === sellingCurrency)
}

/** Converted only: the bound profile is active, with the bound kind and label. */
export function profileHolds(bindings: DraftBindingsV2, reference: ReferenceStateV2): boolean {
  if (bindings.profile === null) return true
  const bound = bindings.profile
  const profile = reference.profiles.find((each) => each.id === bound.profileId)
  return profile !== undefined && !profile.deactivated && profile.kind === bound.kind && profile.label === bound.label
}

/** Converted only: the bound entry is still its profile's active entry for (quote currency → selling currency), as bound. */
export function rateHolds(bindings: DraftBindingsV2, sellingCurrency: RegistryCurrency, reference: ReferenceStateV2): boolean {
  if (bindings.rateEntry === null || bindings.profile === null) return bindings.rateEntry === null && bindings.profile === null
  const bound = bindings.rateEntry
  const rate = reference.rates.find((each) => each.id === bound.rateEntryId)
  return rate !== undefined && !rate.superseded && rate.profileId === bindings.profile.profileId && rate.base === bindings.quote.currency && rate.base === bound.base
    && rate.quote === sellingCurrency && rate.quote === bound.quote && rate.rate === bound.rate && rate.revision === bound.revision
}

/** Only the k of the selling currency matters to an approval, never the revision number itself. */
export function roundingHolds(bindings: DraftBindingsV2, sellingCurrency: RegistryCurrency, reference: ReferenceStateV2): boolean {
  return currentIncrement(reference.storeRules, sellingCurrency) === bindings.storeRules.increment
}

// ---- Reproduction ---------------------------------------------------------------------------

export type ReproductionV2 =
  | { readonly ok: true; readonly price: CalculatedPriceV2; readonly reason: 'reproduced' | 'result_mismatch' | 'evidence_mismatch' | 'digest_mismatch' }
  | { readonly ok: false }

/** Engine v2's input from a v2 draft's stored inputs and bindings: nothing else feeds the engine. */
export function engineInputOfV2(draft: Pick<CalculatedDraftRecordV2, 'sellingCurrency' | 'mode' | 'bindings' | 'inputs'>): PricingInputV2 {
  const { quote, rateEntry, storeRules } = draft.bindings
  const goldQuote = { karat: quote.karat, currency: quote.currency, amountPerGram: quote.amountPerGram }
  return {
    sellingCurrency: draft.sellingCurrency,
    karat: draft.inputs.karat,
    netWeightGrams: draft.inputs.netWeightGrams,
    gold: draft.mode === 'direct' || rateEntry === null
      ? { mode: 'direct', quote: goldQuote }
      : { mode: 'converted', quote: goldQuote, rate: { base: rateEntry.base, quote: rateEntry.quote, rate: rateEntry.rate } },
    making: draft.inputs.making,
    charges: draft.inputs.charges,
    method: draft.inputs.method,
    tax: draft.inputs.tax,
    increment: storeRules.increment,
  }
}

/** Re-runs engine v2 on the stored inputs and bindings; any thrown error reads as « not reproducible », never a pass. */
export function reproduceV2(draft: CalculatedDraftRecordV2, digest: (text: string) => string): ReproductionV2 {
  try {
    const result = calculatePriceV2(engineInputOfV2(draft))
    if (!result.ok) return { ok: false }
    const price = result.value
    const preview = previewOfV2(price)
    if (preview.netMinor !== draft.result.netMinor || preview.taxMinor !== draft.result.taxMinor || preview.grossMinor !== draft.result.grossMinor
      || preview.belowValuationBasis !== draft.result.belowValuationBasis) return { ok: true, price, reason: 'result_mismatch' }
    if (canonicalJson(evidenceOfV2(price)) !== canonicalJson(draft.evidence)) return { ok: true, price, reason: 'evidence_mismatch' }
    // calculationDigestTextV2 throws on bindings that disagree with the calculation: not reproducible.
    if (digest(calculationDigestTextV2(draft.bindings, price)) !== draft.digest) return { ok: true, price, reason: 'digest_mismatch' }
    return { ok: true, price, reason: 'reproduced' }
  } catch {
    return { ok: false }
  }
}

// ---- History checks (engine v1's rules, both engines) ------------------------------------

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

/** A v2 draft record's own consistency, beyond its reader's: gross = net + tax, a sane revision and the chain fields. */
function isDraftRecordV2(record: CalculatedDraftRecordV2): boolean {
  const ids = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
  return ids(record.id) && ids(record.productId) && ids(record.revision) && (record.supersedes === null || ids(record.supersedes))
    && (record.supersededAt === null || instant(record.supersededAt) !== null) && instant(record.createdAt) !== null
    && BigInt(record.result.netMinor) + BigInt(record.result.taxMinor) === BigInt(record.result.grossMinor)
}

/** The product's drafts in one chain (engine v1's `analyzeCalculatedDraftHistory` rules, both engines); null when broken. */
export function draftChainOf(records: readonly CalculatedDraftHistoryEntry[], productId: number): readonly CalculatedDraftHistoryEntry[] | null {
  const ids = new Set<number>()
  for (const record of records) {
    const ok = isEngineV2Record(record) ? isDraftRecordV2(record) : isCalculatedDraftRecord(record as CalculatedDraftRecord)
    if (!ok || record.productId !== productId || ids.has(record.id)) return null
    ids.add(record.id)
  }
  const chain = [...records].sort((a, b) => a.revision - b.revision)
  if (chain.some((record, index) => record.revision !== index + 1)) return null
  const live = chain.filter((record) => record.supersededAt === null)
  if (chain.length && (live.length !== 1 || live[0] !== chain[chain.length - 1])) return null
  for (let index = 0; index < chain.length; index += 1) {
    const record = chain[index]
    const previous = index > 0 ? chain[index - 1] : null
    if (record.supersedes !== (previous?.id ?? null)) return null
    if (previous && (instant(previous.supersededAt) !== instant(record.createdAt) || instant(record.createdAt)! < instant(previous.createdAt)!)) return null
  }
  return chain
}

type Binds = { readonly draftId: number; readonly draftRevision: number; readonly calculationDigest: string }

function bindsTo(record: Binds, draft: CalculatedDraftHistoryEntry): boolean {
  return record.draftId === draft.id && record.draftRevision === draft.revision && record.calculationDigest === draft.digest
}

function sameV1Quote(a: { quoteId: number; karat: number; revision: number; usdPerGram: string }, b: { quoteId: number; karat: number; revision: number; usdPerGram: string }): boolean {
  return a.quoteId === b.quoteId && a.karat === b.karat && a.revision === b.revision && a.usdPerGram === b.usdPerGram
}

function evidenceTerms(draft: CalculatedDraftHistoryEntry): { valuationBasis: string; exactNet: string } {
  return { valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet }
}

/** An acknowledgement binds a draft of its own engine, with that engine's quote binding (v2: currency and amount). */
function acknowledgementMatches(acknowledgement: BasisAcknowledgementEntry, draft: CalculatedDraftHistoryEntry): boolean {
  if (!bindsTo(acknowledgement, draft)) return false
  if (isEngineV2Record(acknowledgement)) {
    if (!isEngineV2Record(draft)) return false
    const bound = draft.bindings.quote
    const quote = acknowledgement.quote
    return quote.quoteId === bound.quoteId && quote.karat === bound.karat && quote.revision === bound.revision && quote.currency === bound.currency && quote.amountPerGram === bound.amountPerGram
  }
  return !isEngineV2Record(draft) && sameV1Quote(acknowledgement.quote, draft.quote)
}

/** An approval binds a draft of its own engine; a v2 approval every binding and the selling currency, by value. */
function approvalMatchesDraft(approval: CalculatedPriceApprovalEntry, draft: CalculatedDraftHistoryEntry): boolean {
  if (!bindsTo(approval, draft)) return false
  if (approval.approved.netMinor !== draft.result.netMinor || approval.approved.taxMinor !== draft.result.taxMinor || approval.approved.grossMinor !== draft.result.grossMinor) return false
  if (approval.belowValuationBasis !== draft.result.belowValuationBasis || approval.tax.mode !== draft.inputs.tax.mode || approval.legalTaxRule !== 'unsupported') return false
  if (isEngineV2Record(approval)) {
    return isEngineV2Record(draft) && approval.sellingCurrency === draft.sellingCurrency && approval.mode === draft.mode
      && canonicalJson(approval.bindings) === canonicalJson(draft.bindings)
  }
  return !isEngineV2Record(draft) && sameV1Quote(approval.quote, draft.quote)
}

/** Engine v1's `decisionHistoryOk` and `approvalHistoryOk`, for both engines. */
export function decisionHistoryHolds(productId: number, drafts: readonly CalculatedDraftHistoryEntry[], reviews: readonly OverlapReviewRecord[],
  acknowledgements: readonly BasisAcknowledgementEntry[], approvals: readonly CalculatedPriceApprovalEntry[]): boolean {
  const byId = new Map(drafts.map((draft) => [draft.id, draft]))
  const reviewChains = new Map<string, OverlapReviewRecord[]>()
  for (const review of reviews) {
    const draft = byId.get(review.draftId)
    if (review.productId !== productId || !draft || !bindsTo(review, draft) || instant(review.reviewedAt) === null) return false
    if (review.supersededAt !== null && instant(review.supersededAt) === null) return false
    const making = review.line === MAKING_LINE
    if (!Number.isSafeInteger(review.line) || review.line < 0 || making !== (review.identityKey === MAKING_IDENTITY_KEY) || making !== (review.review.kind === 'making')) return false
    if (review.review.kind === 'making' && review.review.makingScope !== 'specified' && review.review.makingIncludedKeys.length > 0) return false
    const key = `${review.draftId}:${review.line}`
    reviewChains.set(key, [...(reviewChains.get(key) ?? []), review])
  }
  const acknowledged = new Set<number>()
  for (const acknowledgement of acknowledgements) {
    const draft = byId.get(acknowledgement.draftId)
    if (acknowledgement.productId !== productId || !draft || !acknowledgementMatches(acknowledgement, draft)) return false
    const terms = evidenceTerms(draft)
    if (!draft.result.belowValuationBasis || acknowledgement.valuationBasis !== terms.valuationBasis || acknowledgement.exactNet !== terms.exactNet) return false
    if (instant(acknowledgement.acknowledgedAt) === null || acknowledged.has(acknowledgement.draftId)) return false
    acknowledged.add(acknowledgement.draftId)
  }
  const reviewsById = new Map(reviews.map((review) => [review.id, review]))
  const approvalChains = new Map<number, CalculatedPriceApprovalEntry[]>()
  for (const approval of approvals) {
    const draft = byId.get(approval.draftId)
    if (approval.productId !== productId || !draft || !approvalMatchesDraft(approval, draft)) return false
    if ((approval.basisAcknowledgementId !== null) !== approval.belowValuationBasis) return false
    if (approval.basisAcknowledgementId !== null && !acknowledgements.some((each) => each.id === approval.basisAcknowledgementId && each.draftId === draft.id)) return false
    if (approval.overlapReviewIds.length !== draft.inputs.charges.length + 1) return false
    if (approval.overlapReviewIds.some((id, line) => { const review = reviewsById.get(id); return !review || review.draftId !== draft.id || review.line !== line })) return false
    if (instant(approval.approvedAt) === null || instant(approval.authSignedInAt) === null || (approval.supersededAt !== null && instant(approval.supersededAt) === null)) return false
    approvalChains.set(approval.draftId, [...(approvalChains.get(approval.draftId) ?? []), approval])
  }
  const unbroken = (chain: readonly { id: number; supersedes: number | null; supersededAt: string | null }[]) => {
    const ordered = [...chain].sort((a, b) => a.id - b.id)
    return ordered.every((each, index) => each.supersedes === (index === 0 ? null : ordered[index - 1].id) && (index === ordered.length - 1) === (each.supersededAt === null))
  }
  return [...reviewChains.values()].every(unbroken) && [...approvalChains.values()].every(unbroken)
}

// ---- Lines (engine v1's `overlapLines` states, for v2's canonical charges) -----------------

export interface LineStateV2 {
  readonly line: number
  readonly identityKey: string | null
  readonly review: OverlapReviewState
  /** The live review that applies to this exact draft, revision, digest and line. */
  readonly live: OverlapReviewRecord | null
}

/** Each line's review state, by engine v1's rules: a review applies only to a calculation the server reproduced. */
export function lineStatesV2(draft: CalculatedDraftRecordV2, price: CalculatedPriceV2 | null, reviews: readonly OverlapReviewRecord[]): LineStateV2[] {
  const keys: (string | null)[] = price ? price.input.charges.map((charge) => charge.identityKey) : draft.inputs.charges.map(() => null)
  const liveOf = (line: number, identityKey: string | null) => {
    const live = reviews.find((review) => review.draftId === draft.id && review.line === line && review.supersededAt === null) ?? null
    return live !== null && identityKey !== null && live.identityKey === identityKey && bindsTo(live, draft) ? live : null
  }
  const makingLive = liveOf(MAKING_LINE, price ? MAKING_IDENTITY_KEY : null)
  const declaration = makingLive?.review.kind === 'making' ? makingLive.review : null
  const included = new Set(declaration?.makingIncludedKeys ?? [])
  const declared = declaration !== null && declaration.makingScope !== 'unknown'
  const lines: LineStateV2[] = [{
    line: MAKING_LINE, identityKey: price ? MAKING_IDENTITY_KEY : null, live: makingLive,
    review: !declaration ? 'not_reviewed' : declaration.makingScope === 'unknown' ? 'unresolved' : 'resolved',
  }]
  keys.forEach((identityKey, index) => {
    const line = index + 1
    const live = liveOf(line, identityKey)
    const decision = live?.review.kind === 'charge' ? live.review.decision : null
    let review: OverlapReviewState = 'not_reviewed'
    if (decision) {
      const inScope = identityKey !== null && included.has(identityKey)
      if (decision === 'distinct') review = declared && inScope ? 'inconsistent' : 'resolved'
      else review = declared && !inScope ? 'inconsistent' : 'correction_required'
    }
    lines.push({ line, identityKey, review, live })
  })
  return lines
}

// ---- The current v2 draft ----------------------------------------------------------------

/** The checks a v2 draft must pass before an approval, in the order the services report them. */
export type ReadinessCheckIdV2 =
  | 'calculation_valid' | 'server_reproduction' | 'current_revision' | 'quote_current' | 'rate_current' | 'profile_current' | 'store_rounding'
  | 'store_currency' | 'engine_accepted' | 'selling_price' | 'making_overlap' | 'valuation_basis'

export interface ReadinessCheckV2 {
  readonly id: ReadinessCheckIdV2
  readonly outcome: ReadinessOutcome
}

/** What a new approval of the v2 draft binds: engine v1's binding, with the v2 bindings instead of the USD quote. */
export interface ApprovalBindingV2 {
  readonly calculation: { readonly draftId: number; readonly draftRevision: number; readonly calculationDigest: string }
  readonly sellingCurrency: RegistryCurrency
  readonly mode: 'direct' | 'converted'
  readonly bindings: DraftBindingsV2
  readonly approved: { readonly netMinor: string; readonly taxMinor: string; readonly grossMinor: string }
  readonly tax: { readonly mode: 'exclusive' | 'inclusive'; readonly ratePercent: string }
  readonly overlapReviewIds: readonly number[]
  readonly basisAcknowledgementId: number | null
  readonly sellingPrice: SellingFacts
  readonly expectedApprovalId: number | null
}

export interface DraftApprovalV2 {
  readonly state: 'none' | 'approved' | 'stale'
  readonly live: CalculatedPriceApprovalRecordV2 | null
  readonly staleReasons: readonly ApprovalStaleReasonV2[]
  readonly binding: ApprovalBindingV2 | null
}

export interface DraftReadinessV2 {
  readonly draft: CalculatedDraftRecordV2
  readonly level: ReadinessLevel
  readonly checks: readonly ReadinessCheckV2[]
  readonly price: CalculatedPriceV2 | null
  readonly verified: boolean
  readonly below: boolean
  readonly lines: readonly LineStateV2[]
  readonly acknowledgementRecord: BasisAcknowledgementRecordV2 | null
  readonly approval: DraftApprovalV2
}

export type AnyEngineReadiness =
  /** `engine`: a current v1 draft after a v2 one, which only engine v1's evaluator may judge (fail closed). */
  | { readonly kind: 'unverifiable'; readonly history: 'drafts' | 'decisions' | 'engine' }
  | { readonly kind: 'none' }
  | { readonly kind: 'assessed'; readonly current: DraftReadinessV2 }

export interface AnyEngineReadinessInput {
  readonly productId: number
  readonly drafts: readonly CalculatedDraftHistoryEntry[]
  readonly reviews: readonly OverlapReviewRecord[]
  readonly acknowledgements: readonly BasisAcknowledgementEntry[]
  readonly approvals: readonly CalculatedPriceApprovalEntry[]
  readonly reference: ReferenceStateV2
  readonly selling: SellingPrice
  readonly sellingFacts: SellingFacts | null
  /** SHA-256 in lower-case hex of a UTF-8 text: the save path's own digest function. */
  readonly digest: (text: string) => string
  /** Test seams only, as engine v1's: the statement versions in force. */
  readonly currentApprovalStatementVersion?: string
  readonly currentAcknowledgementStatementVersion?: string
  /** Test seam only: the acceptance predicate; the constant's own predicate otherwise. */
  readonly engineAccepted?: (engine: string) => boolean
}

function readinessLevelOf(checks: readonly ReadinessCheckV2[]): ReadinessLevel {
  if (checks.some((check) => check.outcome === 'blocked')) return 'blocked'
  if (checks.some((check) => check.outcome === 'owner_decision')) return 'owner_decision'
  return 'ready_for_approval'
}

/** True when the stored digest is the SHA-256 of statement v2 rebuilt from the approval's own values. */
export function statementMatchesV2(approval: CalculatedPriceApprovalRecordV2, digest: (text: string) => string): boolean {
  try {
    const text = approvalStatementTextV2(approvalStatementV2({
      sellingCurrency: approval.sellingCurrency, grossMinor: approval.approved.grossMinor, netMinor: approval.approved.netMinor, taxMinor: approval.approved.taxMinor,
      draftRevision: approval.draftRevision, calculationDigest: approval.calculationDigest, bindings: approval.bindings,
      taxMode: approval.tax.mode, taxRatePercent: approval.tax.ratePercent, statedJurisdiction: approval.tax.statedJurisdiction,
      basisAcknowledgementId: approval.basisAcknowledgementId, selling: approval.selling,
    }))
    return digest(text) === approval.statementDigest
  } catch {
    return false
  }
}

function sellingOutcome(selling: SellingPrice): ReadinessOutcome {
  return selling.state === 'published' ? 'warning' : selling.state === 'unpublished' ? 'satisfied' : 'blocked'
}

function assessCurrentV2(draft: CalculatedDraftRecordV2, input: AnyEngineReadinessInput): DraftReadinessV2 {
  const { reference } = input
  const reproduction = reproduceV2(draft, input.digest)
  const price = reproduction.ok ? reproduction.price : null
  const verified = reproduction.ok && reproduction.reason === 'reproduced'
  // Engine v2's own rule, the draft's stored flag, which the reproduction compared with the engine's
  // (`verified`): the exact comparison and, with an increment k > 1, the final net too. The exact comparison alone missed
  // a net that k rounds down below the basis, against the stored flag the multi-currency migration's CHECKs pair with
  // the acknowledgement.
  const below = draft.result.belowValuationBasis
  const lines = lineStatesV2(draft, price, verified ? input.reviews : [])
  const ofDraft = input.acknowledgements.find((each) => each.draftId === draft.id) ?? null
  const acknowledgementStatement = input.currentAcknowledgementStatementVersion ?? BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION
  const acknowledgementRecord = verified && below && ofDraft !== null && isEngineV2Record(ofDraft) && acknowledgementMatches(ofDraft, draft)
    && ofDraft.valuationBasis === draft.evidence.valuationBasis && ofDraft.exactNet === draft.evidence.exactNet && ofDraft.statementVersion === acknowledgementStatement ? ofDraft : null
  const quoteOk = quoteHolds(draft.bindings, draft.sellingCurrency, draft.mode, reference)
  const profileOk = profileHolds(draft.bindings, reference)
  const rateOk = rateHolds(draft.bindings, draft.sellingCurrency, reference)
  const roundingOk = roundingHolds(draft.bindings, draft.sellingCurrency, reference)
  const currencyOk = reference.storeCurrency === draft.sellingCurrency
  const accepted = (input.engineAccepted ?? isPricingEngineAcceptedForNewApprovals)(draft.pricingEngine)
  const pass = (ok: boolean): ReadinessOutcome => (ok ? 'satisfied' : 'blocked')
  const resolved = lines.every((line) => line.review === 'resolved')
  const checks: ReadinessCheckV2[] = [
    { id: 'calculation_valid', outcome: pass(reproduction.ok) },
    { id: 'server_reproduction', outcome: pass(verified) },
    { id: 'current_revision', outcome: pass(draft.supersededAt === null) },
    { id: 'quote_current', outcome: pass(quoteOk) },
    { id: 'rate_current', outcome: pass(rateOk) },
    { id: 'profile_current', outcome: pass(profileOk) },
    { id: 'store_rounding', outcome: pass(roundingOk) },
    { id: 'store_currency', outcome: pass(currencyOk) },
    { id: 'engine_accepted', outcome: pass(accepted) },
    { id: 'selling_price', outcome: sellingOutcome(input.selling) },
    { id: 'making_overlap', outcome: verified && resolved ? 'recorded' : 'blocked' },
    {
      id: 'valuation_basis',
      outcome: !verified ? 'blocked' : !below ? 'satisfied' : acknowledgementRecord ? 'recorded'
        // Engine v1's rule: an acknowledgement under another statement version strands the draft (blocked).
        : ofDraft !== null ? 'blocked' : 'owner_decision',
    },
  ]
  const level = readinessLevelOf(checks)

  const ofApprovals = input.approvals.filter((approval) => approval.draftId === draft.id)
  const liveEntry = ofApprovals.find((approval) => approval.supersededAt === null) ?? null
  const live = liveEntry !== null && isEngineV2Record(liveEntry) ? liveEntry : null
  const reasons: ApprovalStaleReasonV2[] = []
  if (live) {
    if (draft.supersededAt !== null) reasons.push('draft_replaced')
    if (!verified) reasons.push('not_reproduced')
    if (!quoteOk) reasons.push('quote_changed')
    if (!rateOk) reasons.push('rate_changed')
    if (!profileOk) reasons.push('profile_changed')
    if (verified) {
      const liveIds = lines.map((line) => line.live?.id ?? null)
      if (!resolved || live.overlapReviewIds.length !== liveIds.length || live.overlapReviewIds.some((id, line) => id !== liveIds[line])) reasons.push('reviews_changed')
      const applicable = below ? acknowledgementRecord?.id ?? null : null
      if (live.basisAcknowledgementId !== applicable || (below && applicable === null)) reasons.push('acknowledgement_changed')
    }
    if (!input.sellingFacts || !sameSellingFacts(live.selling, input.sellingFacts)) reasons.push('selling_price_changed')
    if (!currencyOk) reasons.push('store_currency')
    if (!roundingOk) reasons.push('store_rounding_changed')
    if (live.statementVersion !== (input.currentApprovalStatementVersion ?? APPROVAL_STATEMENT_VERSION_V2) || !statementMatchesV2(live, input.digest)) reasons.push('statement_changed')
    if (!accepted) reasons.push('engine_changed')
  }
  const sellingFacts = input.sellingFacts
  const binding: ApprovalBindingV2 | null = draft.supersededAt === null && verified && price && level === 'ready_for_approval' && sellingFacts
    && lines.every((line) => line.live !== null) && (!below || acknowledgementRecord !== null)
    ? {
      calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest },
      sellingCurrency: draft.sellingCurrency, mode: draft.mode, bindings: draft.bindings,
      approved: { netMinor: draft.result.netMinor, taxMinor: draft.result.taxMinor, grossMinor: draft.result.grossMinor },
      tax: { mode: price.input.tax.mode, ratePercent: price.input.tax.ratePercent },
      overlapReviewIds: lines.map((line) => line.live!.id),
      basisAcknowledgementId: below ? acknowledgementRecord!.id : null,
      sellingPrice: sellingFacts,
      expectedApprovalId: liveEntry?.id ?? null,
    }
    : null
  const approval: DraftApprovalV2 = {
    // A live approval of another engine than its draft's cannot pass the history check; read as stale if it ever did.
    state: liveEntry === null ? 'none' : live === null || reasons.length ? 'stale' : 'approved',
    live, staleReasons: live === null && liveEntry !== null ? ['not_reproduced'] : reasons, binding,
  }
  return { draft, level, checks, price, verified, below, lines, acknowledgementRecord, approval }
}

/** A history holding any v2 record: the product's current draft, assessed by its engine. Fails closed as engine v1's does. */
export function assessAnyEngineReadiness(input: AnyEngineReadinessInput): AnyEngineReadiness {
  const chain = draftChainOf(input.drafts, input.productId)
  if (chain === null) return { kind: 'unverifiable', history: 'drafts' }
  if (!decisionHistoryHolds(input.productId, chain, input.reviews, input.acknowledgements, input.approvals)) return { kind: 'unverifiable', history: 'decisions' }
  const current = chain.length ? chain[chain.length - 1] : null
  if (!current) return { kind: 'none' }
  if (!isEngineV2Record(current)) return { kind: 'unverifiable', history: 'engine' }
  return { kind: 'assessed', current: assessCurrentV2(current, input) }
}

/** True when any record of the product is an engine v2 record: the history then goes to `assessAnyEngineReadiness`. */
export function holdsEngineV2(records: { readonly drafts: readonly object[]; readonly acknowledgements?: readonly object[]; readonly approvals?: readonly object[] }): boolean {
  return [...records.drafts, ...(records.acknowledgements ?? []), ...(records.approvals ?? [])].some((record) => isEngineV2Record(record))
}
