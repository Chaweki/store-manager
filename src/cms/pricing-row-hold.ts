// The product and store-currency row locks of the Manager's calculated-price writes: the draft save, the overlap review,
// the below-basis acknowledgement and the approval.
//
// Those writes run in the Manager process on its own database login. Their transactions lock the product row (FOR KEY
// SHARE for the draft and the reviews, FOR SHARE for the approval, so a publication, hide or price edit waits) and, for
// the draft and the approval, the store-currency row FOR SHARE. A row lock needs UPDATE, and the staged runtime writes
// no product or store-currency row, so it cannot take them: a fault probe found every one of those routes answering 500
// under it. Where the reviewed definer is installed (database/v3/profile/08-040-collection-delete.sql,
// djs_runtime_pricing_hold) it takes the locks, held until the caller's transaction ends, and is the only path;
// elsewhere (the legacy and test logins, which may lock those rows) the same statements run directly. A login that can
// do neither fails, closed: the caller's transaction aborts and the route answers its static failure text.
//
// Call it in the caller's open transaction, after the owner session hold (src/server/auth/authority-hold.ts) and before
// the quote and draft rows: the services' lock order is unchanged. It reads nothing: after it returns true the caller
// reads the locked rows with plain SELECTs. The tables' own guard triggers take the same locks through the same
// definer where it is callable (migration 20261115_190000_v200_pricing_guard_locks).

export const PRICING_HOLD_INSTALLED_SQL = "SELECT pg_catalog.to_regprocedure('public.djs_runtime_pricing_hold(integer,boolean,boolean)') IS NOT NULL AS installed"
export const PRICING_HOLD_SQL = 'SELECT public.djs_runtime_pricing_hold($1::integer, $2::boolean, $3::boolean) AS held'
/** The direct statements where the definer is not installed: the services' own locks before the definer existed. */
export const PRODUCT_KEY_SHARE_SQL = 'SELECT id FROM jewelry_products WHERE id = $1 FOR KEY SHARE'
export const PRODUCT_SHARE_SQL = 'SELECT id FROM jewelry_products WHERE id = $1 FOR SHARE'
export const STORE_CURRENCY_SHARE_SQL = 'SELECT currency::text AS currency FROM store_currency WHERE id = 1 FOR SHARE'

/** A `pg` client or a `Queryable` (src/server/db/queryable.ts), inside the caller's open transaction. */
type Query = { query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }> }

export type PricingHold = {
  /** FOR SHARE on the product row (the approval); otherwise FOR KEY SHARE (the draft and the reviews). */
  readonly share: boolean
  /** Also the store-currency row FOR SHARE, after the product row (the draft and the approval). */
  readonly store: boolean
}

const first = (rows: readonly unknown[]): Readonly<Record<string, unknown>> | undefined => {
  const row = rows[0]
  return typeof row === 'object' && row !== null ? row as Readonly<Record<string, unknown>> : undefined
}

/**
 * Locks the product row and, when asked, the store-currency row, in the caller's open transaction. Returns false when
 * the product does not exist (the store row is then not locked); throws on any database failure.
 */
export async function holdPricingRows(tx: Query, productId: number, hold: PricingHold): Promise<boolean> {
  if (!Number.isSafeInteger(productId) || productId <= 0 || productId > 2_147_483_647) throw new Error('A pricing hold needs a product')
  if (first((await tx.query(PRICING_HOLD_INSTALLED_SQL)).rows)?.installed === true) {
    return first((await tx.query(PRICING_HOLD_SQL, [productId, hold.share, hold.store])).rows)?.held === true
  }
  const product = await tx.query(hold.share ? PRODUCT_SHARE_SQL : PRODUCT_KEY_SHARE_SQL, [productId])
  if (product.rows.length !== 1) return false
  if (hold.store) await tx.query(STORE_CURRENCY_SHARE_SQL)
  return true
}

// ---- The hold of an engine v2 write ---------------------------------------------------------------------------------
//
// A write that binds engine v2 rows (a v2 draft, a review or acknowledgement of one, a v2 approval, the publication of
// a v2 price) takes profile file 19's `djs_r29_pricing_hold` IN PLACE OF 040's hold above: it locks, in this order, the
// product (FOR SHARE, or FOR KEY SHARE), the store-currency row, the active store-rules revision, the gold quote and,
// in converted mode, the profile and the rate entry, all until the caller's transaction ends. The pricing guards of
// profile file 19 require it for every v2 row (`r29-pricing-hold-missing` otherwise); there is no direct fallback: a
// login that cannot call it fails closed. The v1 paths never call it.

export const R29_PRICING_HOLD_SQL = 'SELECT public.djs_r29_pricing_hold($1::integer, $2::boolean, $3::integer, $4::integer, $5::integer) AS held'

export type PricingHoldV2 = {
  /** FOR SHARE on the product row (an approval, a publication); otherwise FOR KEY SHARE (a draft, a review, an acknowledgement). */
  readonly share: boolean
  /** The bound gold quote. */
  readonly quote: number
  /** Converted mode: the bound profile and rate entry, both or neither (the definer refuses one alone). */
  readonly profile: number | null
  readonly rate: number | null
}

const isInt4Id = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647

/**
 * Takes the v2 hold in the caller's open transaction. Returns false when the product does not exist (nothing else is
 * then locked); throws on any database failure, a missing definer included, and before any statement on bad input.
 */
export async function holdPricingRowsV2(tx: Query, productId: number, hold: PricingHoldV2): Promise<boolean> {
  if (!isInt4Id(productId) || !isInt4Id(hold.quote) || (hold.profile === null) !== (hold.rate === null)
    || (hold.profile !== null && !isInt4Id(hold.profile)) || (hold.rate !== null && !isInt4Id(hold.rate))) throw new Error('A pricing hold needs a product and its bindings')
  return first((await tx.query(R29_PRICING_HOLD_SQL, [productId, hold.share, hold.quote, hold.profile, hold.rate])).rows)?.held === true
}
