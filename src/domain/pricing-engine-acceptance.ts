// The pricing engines accepted for new approvals, and how a stored row names its engine.
//
// Two engines exist in the schema. Engine v2 (`R29_ENGINE_ID`, multi-currency: direct or converted gold quotes, exchange
// rates, store rounding) is the only engine this application accepts for new drafts, approvals, acknowledgements,
// activations and publications. Engine v1 (`CALCULATED_DRAFT_ENGINE`, the earlier USD-only engine) is retired: its
// shared primitives (exact decimal arithmetic, gold quotes, overlap reviews) remain because engine v2 is built on them,
// but no route accepts a v1 request, and a stored v1 row reads as `engine_changed` (stale), never as approvable.
//
// The database is unchanged: its CHECKs (src/migrations/20261130_120000_r29_s3b_pricing_chain.ts) still admit both
// engines on drafts, approvals and activations, engine v1 as `pricing_engine IS NULL`. That is the safe direction: the
// application may refuse what the database admits, never the reverse. pricing-engine-acceptance.test.ts pins it: the
// accepted engines are exactly the admitted ones minus the retired engine v1, so the application can neither accept an
// engine the database would refuse nor silently start accepting engine v1 again.
//
// One constant decides acceptance: the readiness evaluator, the server verdict, the publication check and the routes all
// read it. An engine outside it is `engine_changed` (stale); an unknown engine stays unreadable and is refused.
//
// Pure: no database, clock or network.

import { CALCULATED_DRAFT_ENGINE } from './calculated-price-draft'
import { R29_ENGINE_ID } from './calculated-price-draft-v2'

/** The engines accepted for new approvals: engine v2 only, from its frozen source. */
export const PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS = Object.freeze([R29_ENGINE_ID] as const)

/** The engines the database still admits but the application no longer accepts. */
export const RETIRED_PRICING_ENGINES = Object.freeze([CALCULATED_DRAFT_ENGINE] as const)

/** An engine the pricing chain can read: engine v1 (retired, read only to refuse it as stale) or engine v2. */
export type KnownPricingEngine = typeof CALCULATED_DRAFT_ENGINE | typeof R29_ENGINE_ID

/**
 * The engine a stored row names through its `pricing_engine` column (drafts, approvals, activations): NULL is engine v1
 * (the migration's convention), the migration's engine v2 identifier is engine v2, and anything else is null:
 * unreadable, never guessed.
 */
export function pricingEngineOfColumn(pricingEngine: unknown): KnownPricingEngine | null {
  if (pricingEngine === null) return CALCULATED_DRAFT_ENGINE
  if (pricingEngine === R29_ENGINE_ID) return R29_ENGINE_ID
  return null
}

/**
 * Whether `engine` may still receive new approvals (and their activation and publication). False for any value outside
 * the constant, which the callers report as `engine_changed` when the engine is otherwise readable.
 */
export function isPricingEngineAcceptedForNewApprovals(engine: unknown): boolean {
  return typeof engine === 'string' && (PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS as readonly string[]).includes(engine)
}
