// Native reads of the store pricing rules, owner only.
//
// One append-only revision chain for the store (one deployment holds one store): each revision names, per registry
// currency, the increment `k` in minor units (an integer from 1 to 10^(e + 4)); a currency it does not name has k = 1,
// and with no revision at all every currency has k = 1 (none is seeded). The table, its CHECK and guards are the
// store-pricing-rules migration's (20261129_210100_r29_s3a_store_pricing_rules). The increments are selected as JSON text
// and parsed here, independent of any pg type parser.
//
// Two reads: the whole history (`readStoreRulesNative`, the chain checked unbroken) and the current revision
// (`readCurrentStoreRulesNative`, null when none exists), which a v2 draft binds by value through
// `storeRulesBindingFor`.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import type { StoreRulesBindingV2 } from '../../../domain/calculated-price-draft-v2'
import { REGISTRY_CURRENCY_CODES, isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { maxIncrementFor } from '../../../domain/pricing-bounds-v2'
import { UnreadableRow, ascendingIds, authorOf, isId, isRow, isUnbrokenChain, isUtcInstant, readRows, utcText, type AuthorLabel } from './shared'

export const STORE_RULES_HISTORY_OPERATION = 'pricing-reference.store-rules'
export const CURRENT_STORE_RULES_OPERATION = 'pricing-reference.current-store-rules'

const STORE_RULES_COLUMNS = `s.id,
  s.revision,
  s.increments::text AS increments,
  s.supersedes_id,
  ${utcText('s.superseded_at')} AS superseded_at,
  ${utcText('s.created_at')} AS created_at,
  u.id AS author_id,
  u.email AS author_email`

export const STORE_RULES_HISTORY_SQL = `SELECT ${STORE_RULES_COLUMNS}
FROM public.store_pricing_rule_revisions s
LEFT JOIN public.users u ON u.id = s.created_by_id
ORDER BY s.id`

/** The active revision (at most one: the table's unique index over a constant); zero rows when none exists. */
export const CURRENT_STORE_RULES_SQL = `SELECT ${STORE_RULES_COLUMNS}
FROM public.store_pricing_rule_revisions s
LEFT JOIN public.users u ON u.id = s.created_by_id
WHERE s.superseded_at IS NULL
ORDER BY s.id`

/** The increments a revision names, `{currency: k}`; an absent currency has k = 1. */
export type StoreIncrements = Readonly<Partial<Record<RegistryCurrency, number>>>

export interface StoreRulesRevisionRecord {
  readonly id: number
  readonly revision: number
  readonly increments: StoreIncrements
  readonly supersedes: number | null
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: AuthorLabel
}

/** One increment as the rules bound it for `currency`: a whole number of minor units from 1 to 10^(e + 4). */
export function isStoreIncrement(currency: RegistryCurrency, value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && BigInt(value) <= maxIncrementFor(currency)
}

/**
 * An increments object, already parsed from JSON: a plain object whose keys are registry currencies, each with a valid
 * increment. Returned frozen in the registry's order; null for anything else (never normalized).
 */
export function readIncrements(value: unknown): StoreIncrements | null {
  if (!isRow(value)) return null
  const result: Partial<Record<RegistryCurrency, number>> = {}
  for (const key of Object.keys(value)) {
    if (!isRegistryCurrency(key) || !isStoreIncrement(key, value[key])) return null
  }
  for (const code of REGISTRY_CURRENCY_CODES) {
    if (Object.prototype.hasOwnProperty.call(value, code)) result[code] = value[code] as number
  }
  return Object.freeze(result)
}

/** Maps one row of STORE_RULES_COLUMNS to the record, or throws. */
export function storeRulesRevisionFromRow(row: unknown): StoreRulesRevisionRecord {
  if (!isRow(row)) throw new UnreadableRow()
  let parsed: unknown
  try { parsed = typeof row.increments === 'string' ? JSON.parse(row.increments) : undefined } catch { throw new UnreadableRow() }
  const increments = readIncrements(parsed)
  const createdBy = authorOf(row.author_id, row.author_email)
  const supersedes = row.supersedes_id
  const supersededAt = row.superseded_at
  if (!isId(row.id) || !isId(row.revision) || !increments || !(supersedes === null || isId(supersedes)) || (row.revision === 1) !== (supersedes === null)
    || !(supersededAt === null || isUtcInstant(supersededAt)) || !isUtcInstant(row.created_at) || !createdBy) {
    throw new UnreadableRow()
  }
  return Object.freeze({ id: row.id, revision: row.revision, increments, supersedes, supersededAt, createdAt: row.created_at, createdBy })
}

/** Every revision, for an authenticated active owner only, in id order: one unbroken chain, or none at all. */
export async function readStoreRulesNative(db: Queryable, principal: OwnerPrincipal): Promise<StoreRulesRevisionRecord[]> {
  return readRows(STORE_RULES_HISTORY_OPERATION, db, principal, STORE_RULES_HISTORY_SQL, null, storeRulesRevisionFromRow,
    (revisions) => ascendingIds(revisions) && (revisions.length === 0 || isUnbrokenChain(revisions)))
}

/** The current revision, for an authenticated active owner only; null when none exists (every currency has k = 1). */
export async function readCurrentStoreRulesNative(db: Queryable, principal: OwnerPrincipal): Promise<StoreRulesRevisionRecord | null> {
  const [current] = await readRows(CURRENT_STORE_RULES_OPERATION, db, principal, CURRENT_STORE_RULES_SQL, null, storeRulesRevisionFromRow,
    (revisions) => revisions.length <= 1 && revisions.every((revision) => revision.supersededAt === null))
  return current ?? null
}

/** The increment `k` the store applies to `currency`: the revision's, or 1 when it names none. */
export function storeIncrementFor(revision: StoreRulesRevisionRecord | null, currency: RegistryCurrency): number {
  return revision?.increments[currency] ?? 1
}

/**
 * What a v2 draft binds of the store rules for its selling currency, by value (`StoreRulesBindingV2`):
 * « none, k = 1 » when no revision exists, otherwise the revision's id, number and the `k` it gives that currency.
 */
export function storeRulesBindingFor(revision: StoreRulesRevisionRecord | null, currency: RegistryCurrency): StoreRulesBindingV2 {
  if (!revision) return Object.freeze({ kind: 'none', increment: 1 })
  return Object.freeze({ kind: 'revision', revisionId: revision.id, revision: revision.revision, increment: storeIncrementFor(revision, currency) })
}
