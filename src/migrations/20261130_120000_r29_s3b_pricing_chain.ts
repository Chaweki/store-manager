// The pricing-chain migration of the multi-currency pricing engine (v2). One atomic migration: the new columns never
// exist under the old guards.
//
// What it does, in one transaction:
// 1. Gold quotes: `currency` (the store-currency enum) and `amount_per_gram`, both nullable;
//    `usd_per_gram` loses NOT NULL; one USD form only, the legacy one (currency NULL, usd_per_gram set): a stated row
//    names EUR, AED or DZD, with its amount at the currency's per-gram scale and below its business maximum
//    (`inputBoundsFor(c).goldQuotePerGram`, src/domain/pricing-bounds-v2.ts). One active quote per (karat, currency):
//    the two NULLS NOT DISTINCT indexes are created before the two old ones are dropped (no window). The usd_per_gram
//    CHECK cannot stay unchanged: its CASE … ELSE false refuses a NULL, so it is re-added with
//    `usd_per_gram IS NULL OR` in front of the same expression (the form CHECK decides when it must be set).
// 2. The binding columns, nullable, NULL meaning « engine v1, direct, USD », named after the engine's
//    bindings (src/domain/calculated-price-draft-v2.ts: quote, profile, rateEntry, storeRules):
//    - drafts and approvals: pricing_engine, gold_mode, quote_currency, quote_amount_per_gram, profile_id,
//      profile_kind, profile_label, rate_entry_id, rate_entry_revision, rate_base, rate_quote, rate, store_rules_id,
//      store_rules_revision, store_rules_increment (the quote's id and revision stay gold_quote_id and quote_revision);
//    - acknowledgements: quote_currency, quote_amount_per_gram;
//    - activations: pricing_engine.
//    A v2 row never uses quote_usd_per_gram (NULL), so on drafts, approvals and acknowledgements it loses NOT NULL; a
//    v1 row must still hold it (the `…_r29_check` CHECKs). So `quote_usd_per_gram IS NOT NULL` ⟺ engine v1, which lets
//    the activation and publication guards tell v1 from v2 through a column djs_product_editor already reads.
// 3. The CHECKs: each existing CHECK keeps its exact expression for v1 rows (`CASE WHEN <v1> THEN (<old>) ELSE true
//    END`); a new `…_r29_check` holds the v1 « every new column NULL » rule and the v2 forms (registry currencies,
//    engine id, mode, bindings, the JSON agreeing with the columns).
// 4. The guards, each replaced only after a complete-definition check of its approved current definition
//    (the calculated-price migrations' text, or the guard-locks migration's « after » (20261115_190000) for
//    djs_calculated_draft_guard and djs_calc_approval_guard) and checked again after: body sha256, every attribute,
//    and a search_path that is none or file 15's. Each new definition is SECURITY INVOKER with
//    `SET search_path = pg_catalog, pg_temp` and schema-qualified relations.
//    - v1 rows keep their earlier rules exactly, made NULL-safe: `IS DISTINCT FROM` for every bound amount, and a v1
//      binding refused against a stated-currency quote (`quote.currency IS NOT NULL` where the invoker reads that
//      column; in the activation and publication guards, whose invoker djs_product_editor has column grants only, the
//      NULL-safe comparison with the bound non-NULL usd_per_gram implies it through gold_quotes_currency_form_check).
//      They take no new lock and keep the guard-locks migration's fallback (the original lock statements wherever
//      040's pricing hold is not callable).
//    - v2 rows require public.djs_r29_pricing_hold (profile file 19), refused `r29-pricing-hold-missing` when it is
//      not callable, which locks in the pricing chain's lock order: product → store currency → store rules →
//      gold quote → profile → rate entry; the guard then locks the draft → reviews → approval as before. They check the
//      store currency (store_currency), the store rules' k for the selling currency (store_rounding_changed:
//      only k counts after the draft), the quote, the profile (profile_changed) and the rate entry
//      (rate_changed), at draft, review, acknowledgement, approval, activation and publication (engine_changed is not
//      a guard's: the application's verdict reports it, src/cms/calculated-price-verdict.ts).
//    - djs_calc_approval_selling_calculated (the guard-locks migration's third rewritten guard) is checked before and
//      after, not replaced: it reads one product fact, currency-free; for a v2 row djs_calc_approval_guard, which fires
//      first (trigger names sort), already holds djs_r29_pricing_hold's product lock.
// 5. No row is written: ADD COLUMN, DROP NOT NULL, index and CHECK changes and function replacements fire
//    no row trigger, so every id, revision, amount, digest and time keeps its bytes. No GRANT, REVOKE or ownership
//    change: profile file 19 grants.
//
// `down` (the store-currency migration's pattern): locks the five tables ACCESS EXCLUSIVE, then refuses while any v2
// row or stated-currency quote exists, or once profile file 19 is installed (recorded by the install ledger, or its
// pricing hold present), since the replaced definers read the new columns. Otherwise it restores every approved
// definition exactly (the bodies rebuilt from the calculated-price migrations and the guard-locks migration's
// REWRITES, checked against the approved sha256; file 15's search_path re-applied where the V3 ledger records it),
// the CHECKs, NOT NULLs and indexes, and drops the new columns.
//
// Proven on disposable PostgreSQL 16 and 17 by tests/integration/pricing-chain.test.ts. Not in Payload's
// schema: no drizzle snapshot (.json) is written.
import { createHash } from 'node:crypto'

import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'
import * as v209Activation from './20261106_193035_v209_calculated_price_activation'
import * as v209Approvals from './20261106_162615_v209_calculated_price_approvals'
import * as v209Drafts from './20261105_200903_v209_calculated_price_drafts'
import * as v209Quotes from './20261105_181902_v209_gold_quotes'
import * as v209Reviews from './20261106_102459_v209_calculated_price_reviews'
import { REWRITES } from './20261115_190000_v200_pricing_guard_locks'

/** Engine v2's identifier (R29_ENGINE_ID, src/domain/calculated-price-draft-v2.ts). */
export const R29_ENGINE = 'r29-multi-currency-pricing-v1'
/**
 * The registry currencies (REGISTRY_CURRENCY_CODES), as every v2 CHECK lists them (compared with the registry by
 * src/domain/multi-currency-sql-lists.test.ts).
 */
export const REGISTRY_SQL = "('EUR', 'USD', 'AED', 'DZD')"
/** The pricing hold of profile file 19, callable by the current role. */
export const R29_HOLD_SIGNATURE = 'public.djs_r29_pricing_hold(integer,boolean,integer,integer,integer)'
const R29_HOLD_CALLABLE = `coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('${R29_HOLD_SIGNATURE}')::pg_catalog.oid, 'EXECUTE'), false)`
const HOLD_MISSING = "RAISE EXCEPTION 'r29-pricing-hold-missing' USING ERRCODE = '23514', CONSTRAINT = 'djs_r29_pricing_hold_missing';"
/** The 040 hold test, as the guard-locks migration writes it (REWRITES[0]). */
const HOLD_040_CALLABLE = "coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_runtime_pricing_hold(integer,boolean,boolean)')::pg_catalog.oid, 'EXECUTE'), false)"
const PINNED = "ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]"

// ---------------------------------------------------------------------------------------------------------------------
// The current approved definitions.

/** The guards this migration replaces, and the one it checks without replacing; `from` names their approved text. */
export const GUARDS = [
  { fn: 'djs_gold_quote_guard', from: '20261105_181902_v209_gold_quotes', replaced: true },
  { fn: 'djs_calculated_draft_guard', from: '20261105_200903_v209_calculated_price_drafts + 20261115_190000_v200_pricing_guard_locks', replaced: true },
  { fn: 'djs_overlap_review_guard', from: '20261106_102459_v209_calculated_price_reviews', replaced: true },
  { fn: 'djs_basis_ack_guard', from: '20261106_102459_v209_calculated_price_reviews', replaced: true },
  { fn: 'djs_calc_approval_guard', from: '20261106_162615_v209_calculated_price_approvals + 20261115_190000_v200_pricing_guard_locks', replaced: true },
  { fn: 'djs_calc_approval_selling_calculated', from: '20261106_193035_v209_calculated_price_activation + 20261115_190000_v200_pricing_guard_locks', replaced: false },
  { fn: 'djs_calc_activation_guard', from: '20261106_193035_v209_calculated_price_activation', replaced: true },
  { fn: 'djs_calc_price_guard', from: '20261106_193035_v209_calculated_price_activation', replaced: true },
] as const
export type GuardName = (typeof GUARDS)[number]['fn']

/**
 * The approved bodies before this migration: the sha256 of pg_proc.prosrc (carriage returns dropped). The
 * calculated-price migrations' texts, and for the two guards the guard-locks migration rewrote (and the third, checked
 * only) that migration's `rewritten` (its APPROVED). `downSql` recomputes them from those migrations and refuses on any
 * difference.
 */
export const APPROVED_BEFORE: Readonly<Record<GuardName, string>> = {
  djs_gold_quote_guard: 'b21a1b5f1ee21f2e69349b875e40d72fd38de407a12cc1bc6e868db3170819da',
  djs_calculated_draft_guard: 'b18761a77c5ed5cf64528649b45ba3c37903c4ea4e803e6fffc9aa6c6153e64c',
  djs_overlap_review_guard: 'a8e6bcbb84b0aaacf3ab82a4b7b736daa457361b24799ff48225b55fc28c881e',
  djs_basis_ack_guard: '4a12495faa528b5bee62fabd768d3b6ce4898faad075b2323856e5b0584052dc',
  djs_calc_approval_guard: 'b1d036b5db26f720a14db1bc39d23ff9f32316378f8329597270ac12c8c001c8',
  djs_calc_approval_selling_calculated: 'f885b03c6186818936ff9e40cf3ecce89fafa88310bc5aacf3faec021c1fa7d5',
  djs_calc_activation_guard: '7493ec9384db9829298682d784e742e1d53b393aca1844419774672b9ad7d71d',
  djs_calc_price_guard: '60f8829644ed6024a3569f1cbd739a0850dec7294cb668d566583311ea2e1a7d',
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

/** The SQL an earlier migration's `up` sends (it only calls db.execute with fixed text). */
async function sqlOf(step: { up: (args: MigrateUpArgs) => Promise<void> }): Promise<string> {
  const parts: string[] = []
  await step.up({ db: { execute: async (query: { readonly text: string }) => { parts.push(query.text) } } })
  return parts.join('\n')
}

/** The body of `CREATE FUNCTION <fn>() RETURNS trigger LANGUAGE plpgsql AS $$…$$;`, exactly once in `text`. */
function triggerBody(text: string, fn: string): string {
  const matches = [...text.matchAll(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION (?:public\\.)?${fn}\\(\\) RETURNS trigger LANGUAGE plpgsql AS \\$\\$([\\s\\S]*?)\\$\\$;`, 'g'))]
  if (matches.length !== 1) throw new Error(`R29-S3b pricing chain: ${fn} is defined ${matches.length} times in its migration, expected once`)
  return matches[0][1]
}

/** The guard-locks migration's rewrites of one guard, applied as its `up` applies them: each statement exactly once. */
function v200After(body: string, fn: string): string {
  let text = body
  for (const rewrite of REWRITES.filter((r) => r.fn === `public.${fn}()`)) {
    if (text.split(rewrite.before).length !== 2) throw new Error(`R29-S3b pricing chain: V2-00's statement of ${fn} is not there exactly once`)
    text = text.replace(rewrite.before, () => rewrite.after)
  }
  return text
}

/** Every guard's approved body before this migration, rebuilt from the migrations that wrote it. */
export async function approvedBodies(): Promise<Record<GuardName, string>> {
  const quotes = await sqlOf(v209Quotes)
  const drafts = await sqlOf(v209Drafts)
  const reviews = await sqlOf(v209Reviews)
  const approvals = await sqlOf(v209Approvals)
  const activation = await sqlOf(v209Activation)
  return {
    djs_gold_quote_guard: triggerBody(quotes, 'djs_gold_quote_guard'),
    djs_calculated_draft_guard: v200After(triggerBody(drafts, 'djs_calculated_draft_guard'), 'djs_calculated_draft_guard'),
    djs_overlap_review_guard: triggerBody(reviews, 'djs_overlap_review_guard'),
    djs_basis_ack_guard: triggerBody(reviews, 'djs_basis_ack_guard'),
    djs_calc_approval_guard: v200After(triggerBody(approvals, 'djs_calc_approval_guard'), 'djs_calc_approval_guard'),
    djs_calc_approval_selling_calculated: v200After(triggerBody(activation, 'djs_calc_approval_selling_calculated'), 'djs_calc_approval_selling_calculated'),
    djs_calc_activation_guard: triggerBody(activation, 'djs_calc_activation_guard'),
    djs_calc_price_guard: triggerBody(activation, 'djs_calc_price_guard'),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The CHECKs: the expressions the calculated-price migrations wrote (the effective ones), kept for v1 rows and restored
// by `down`.

export const OLD_CHECKS = {
  gold_quotes_usd_per_gram_check: `CASE WHEN usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$' THEN usd_per_gram::numeric > 0 AND usd_per_gram::numeric <= 100000 ELSE false END`,
  calculated_price_drafts_amounts_check: `CASE
    WHEN net_minor ~ '^(0|[1-9][0-9]{0,15})$' AND tax_minor ~ '^(0|[1-9][0-9]{0,15})$' AND gross_minor ~ '^(0|[1-9][0-9]{0,15})$'
         AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'
    THEN net_minor::numeric >= 1 AND gross_minor::numeric >= 1 AND gross_minor::numeric <= 9007199254740991
         AND gross_minor::numeric = net_minor::numeric + tax_minor::numeric
         AND quote_usd_per_gram::numeric > 0 AND quote_usd_per_gram::numeric <= 100000
    ELSE false END`,
  calculated_price_drafts_consistency_check: `
    pricing_currency = 'USD' AND legal_tax_rule = 'unsupported' AND calculation_digest ~ '^[0-9a-f]{64}$'
    AND jsonb_typeof(inputs) = 'object' AND jsonb_typeof(canonical_inputs) = 'object' AND jsonb_typeof(evidence) = 'object'
    AND inputs->>'karat' = karat::text AND canonical_inputs->>'karat' = karat::text
    AND canonical_inputs->>'pricingCurrency' = 'USD'
    AND canonical_inputs->'goldQuote'->>'karat' = karat::text
    AND canonical_inputs->'goldQuote'->>'currency' = 'USD'
    AND canonical_inputs->'goldQuote'->>'usdPerGram' = quote_usd_per_gram
    AND evidence->>'legalTaxRule' = 'unsupported'`,
  calculated_price_basis_acknowledgements_values_check: `
    draft_revision >= 1 AND draft_revision <= 2147483647 AND draft_revision = trunc(draft_revision)
    AND quote_revision >= 1 AND quote_revision <= 2147483647 AND quote_revision = trunc(quote_revision)
    AND calculation_digest ~ '^[0-9a-f]{64}$'
    AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'
    AND valuation_basis ~ '^(0|[1-9][0-9]*)/[1-9][0-9]*$' AND char_length(valuation_basis) <= 600
    AND exact_net ~ '^(0|[1-9][0-9]*)/[1-9][0-9]*$' AND char_length(exact_net) <= 600
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'`,
  calculated_price_approvals_values_check: `
    draft_revision >= 1 AND draft_revision <= 2147483647 AND draft_revision = trunc(draft_revision)
    AND quote_revision >= 1 AND quote_revision <= 2147483647 AND quote_revision = trunc(quote_revision)
    AND calculation_digest ~ '^[0-9a-f]{64}$'
    AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'
    AND pricing_currency = 'USD'
    AND CASE WHEN net_minor ~ '^(0|[1-9][0-9]{0,15})$' AND tax_minor ~ '^(0|[1-9][0-9]{0,15})$' AND gross_minor ~ '^(0|[1-9][0-9]{0,15})$'
          THEN gross_minor::numeric = net_minor::numeric + tax_minor::numeric
          ELSE false END
    AND tax_mode IN ('exclusive', 'inclusive')
    AND tax_rate_percent ~ '^(0|[1-9][0-9]{0,2})[.][0-9]{4}$'
    AND stated_jurisdiction ~ '^[A-Z]{2}$'
    AND legal_tax_rule = 'unsupported'
    AND jsonb_typeof(overlap_review_ids) = 'array' AND jsonb_array_length(overlap_review_ids) >= 1
    AND (basis_acknowledgement_id IS NULL) = (below_valuation_basis IS NOT TRUE)
    AND (selling_status IS NULL OR selling_status IN ('published', 'draft'))
    AND (selling_pricing_method IS NULL OR selling_pricing_method IN ('fixed', 'custom', 'calculated'))
    AND (selling_currency IS NULL OR selling_currency IN ('EUR', 'USD', 'AED', 'DZD'))
    AND (selling_price_minor IS NULL OR selling_price_minor = trunc(selling_price_minor))
    AND (selling_custom_price_minor IS NULL OR selling_custom_price_minor = trunc(selling_custom_price_minor))
    AND (selling_calculated_price_minor IS NULL OR selling_calculated_price_minor = trunc(selling_calculated_price_minor))
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'
    AND statement_digest ~ '^[0-9a-f]{64}$'
    AND auth_session_ref ~ '^[0-9a-f]{64}$'`,
  calculated_price_activations_values_check: `
    amount_basis = 'gross'
    AND amount_minor >= 1 AND amount_minor <= 9007199254740991 AND amount_minor = trunc(amount_minor)
    AND pricing_currency = 'USD'
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'
    AND statement_digest ~ '^[0-9a-f]{64}$'
    AND auth_session_ref ~ '^[0-9a-f]{64}$'`,
} as const
type CheckName = keyof typeof OLD_CHECKS
const CHECK_TABLE: Readonly<Record<CheckName, string>> = {
  gold_quotes_usd_per_gram_check: 'public.gold_quotes',
  calculated_price_drafts_amounts_check: 'public.calculated_price_drafts',
  calculated_price_drafts_consistency_check: 'public.calculated_price_drafts',
  calculated_price_basis_acknowledgements_values_check: 'public.calculated_price_basis_acknowledgements',
  calculated_price_approvals_values_check: 'public.calculated_price_approvals',
  calculated_price_activations_values_check: 'public.calculated_price_activations',
}

/** One exact clause of an old CHECK replaced, for the v2 form of the same rules. */
function replacedOnce(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) throw new Error('R29-S3b pricing chain: a CHECK clause is not there exactly once')
  return text.replace(from, () => to)
}

const QUOTE_USD_CLAUSE = "AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'"
/** A stated per-gram amount: scale e + 2 = 4 for every registry currency; the largest maximum (DZD, 10^8) has 9 digits. */
const AMOUNT_PER_GRAM_FORM = "'^(0|[1-9][0-9]{0,8})[.][0-9]{4}$'"

/**
 * Stated gold quotes: per registry currency but USD (legacy form only), the per-gram pattern and the business
 * maximum (`inputBoundsFor(c).goldQuotePerGram`: EUR ×1, AED ×10, DZD ×1000 of USD's 100000.0000).
 */
export const STATED_QUOTE_MAXIMA = [
  { currency: 'EUR', digits: 6, max: '100000' },
  { currency: 'AED', digits: 7, max: '1000000' },
  { currency: 'DZD', digits: 9, max: '100000000' },
] as const

const V1_NEW_COLUMNS_NULL = `pricing_engine IS NULL AND gold_mode IS NULL AND quote_currency IS NULL AND quote_amount_per_gram IS NULL
      AND profile_id IS NULL AND profile_kind IS NULL AND profile_label IS NULL
      AND rate_entry_id IS NULL AND rate_entry_revision IS NULL AND rate_base IS NULL AND rate_quote IS NULL AND rate IS NULL
      AND store_rules_id IS NULL AND store_rules_revision IS NULL AND store_rules_increment IS NULL`

/** The v2 binding forms of a draft or an approval. */
const V2_BINDING_FORMS = `pricing_engine = '${R29_ENGINE}'
      AND pricing_currency IN ${REGISTRY_SQL}
      AND quote_usd_per_gram IS NULL AND quote_currency IS NOT NULL
      AND quote_amount_per_gram ~ ${AMOUNT_PER_GRAM_FORM}
      AND CASE gold_mode
        WHEN 'direct' THEN quote_currency::text = pricing_currency
          AND profile_id IS NULL AND profile_kind IS NULL AND profile_label IS NULL
          AND rate_entry_id IS NULL AND rate_entry_revision IS NULL AND rate_base IS NULL AND rate_quote IS NULL AND rate IS NULL
        WHEN 'converted' THEN quote_currency::text <> pricing_currency
          AND profile_id >= 1 AND profile_kind IS NOT NULL AND profile_label IS NOT NULL
          AND rate_entry_id >= 1 AND rate_entry_revision >= 1 AND rate_base = quote_currency AND rate_quote::text = pricing_currency
          AND CASE WHEN rate ~ '^(0|[1-9][0-9]{0,9})[.][0-9]{10}$' THEN rate::numeric > 0 AND rate::numeric <= 1000000000 ELSE false END
        ELSE false END
      AND store_rules_increment >= 1 AND store_rules_increment <= 1000000
      AND (store_rules_id IS NULL) = (store_rules_revision IS NULL)
      AND (store_rules_id IS NULL OR (store_rules_id >= 1 AND store_rules_revision >= 1))
      AND (store_rules_id IS NOT NULL OR store_rules_increment = 1)`

/** The new CHECKs: v1 rows hold no new value (and their legacy quote amount); v2 rows their complete form. */
export const R29_CHECKS = {
  gold_quotes_currency_form_check: {
    table: 'public.gold_quotes',
    expression: `CASE
    WHEN currency IS NULL THEN usd_per_gram IS NOT NULL AND amount_per_gram IS NULL
    WHEN usd_per_gram IS NOT NULL OR amount_per_gram IS NULL THEN false
${STATED_QUOTE_MAXIMA.map((m) => `    WHEN currency = '${m.currency}' THEN CASE WHEN amount_per_gram ~ '^(0|[1-9][0-9]{0,${m.digits - 1}})[.][0-9]{4}$' THEN amount_per_gram::numeric > 0 AND amount_per_gram::numeric <= ${m.max} ELSE false END`).join('\n')}
    ELSE false END`,
  },
  calculated_price_drafts_r29_check: {
    table: 'public.calculated_price_drafts',
    expression: `CASE WHEN pricing_engine IS NULL THEN quote_usd_per_gram IS NOT NULL
      AND ${V1_NEW_COLUMNS_NULL}
    ELSE coalesce(${V2_BINDING_FORMS}
      AND CASE WHEN net_minor ~ '^(0|[1-9][0-9]{0,15})$' AND tax_minor ~ '^(0|[1-9][0-9]{0,15})$' AND gross_minor ~ '^(0|[1-9][0-9]{0,15})$'
        THEN net_minor::numeric >= 1 AND gross_minor::numeric >= 1 AND gross_minor::numeric <= 9007199254740991
          AND gross_minor::numeric = net_minor::numeric + tax_minor::numeric
        ELSE false END
      AND legal_tax_rule = 'unsupported' AND calculation_digest ~ '^[0-9a-f]{64}$'
      AND jsonb_typeof(inputs) = 'object' AND jsonb_typeof(canonical_inputs) = 'object' AND jsonb_typeof(evidence) = 'object'
      AND inputs->>'karat' = karat::text AND canonical_inputs->>'karat' = karat::text
      AND canonical_inputs->>'sellingCurrency' = pricing_currency
      AND canonical_inputs->'gold'->>'mode' = gold_mode
      AND canonical_inputs->'gold'->'quote'->>'karat' = karat::text
      AND canonical_inputs->'gold'->'quote'->>'currency' = quote_currency::text
      AND canonical_inputs->'gold'->'quote'->>'amountPerGram' = quote_amount_per_gram
      AND CASE gold_mode
        WHEN 'direct' THEN canonical_inputs->'gold'->'rate' IS NULL
        ELSE canonical_inputs->'gold'->'rate'->>'base' = rate_base::text AND canonical_inputs->'gold'->'rate'->>'quote' = rate_quote::text
          AND canonical_inputs->'gold'->'rate'->>'rate' = rate AND canonical_inputs->'gold'->'rate'->>'direction' = 'reference_to_selling' END
      AND canonical_inputs->'increment' = to_jsonb(store_rules_increment)
      AND evidence->>'engine' = pricing_engine AND evidence->>'legalTaxRule' = 'unsupported'
      AND evidence->'rule'->>'currency' = pricing_currency AND evidence->'rule'->'increment' = to_jsonb(store_rules_increment), false) END`,
  },
  calculated_price_basis_acknowledgements_r29_check: {
    table: 'public.calculated_price_basis_acknowledgements',
    expression: `CASE WHEN quote_currency IS NULL THEN quote_usd_per_gram IS NOT NULL AND quote_amount_per_gram IS NULL
    ELSE coalesce(${replacedOnce(OLD_CHECKS.calculated_price_basis_acknowledgements_values_check, QUOTE_USD_CLAUSE, `AND quote_usd_per_gram IS NULL AND quote_amount_per_gram ~ ${AMOUNT_PER_GRAM_FORM}`).trim()}, false) END`,
  },
  calculated_price_approvals_r29_check: {
    table: 'public.calculated_price_approvals',
    expression: `CASE WHEN pricing_engine IS NULL THEN quote_usd_per_gram IS NOT NULL
      AND ${V1_NEW_COLUMNS_NULL}
    ELSE coalesce(${V2_BINDING_FORMS}
      AND ${replacedOnce(replacedOnce(OLD_CHECKS.calculated_price_approvals_values_check, QUOTE_USD_CLAUSE, ''), "AND pricing_currency = 'USD'", '').trim()}, false) END`,
  },
  calculated_price_activations_r29_check: {
    table: 'public.calculated_price_activations',
    expression: `CASE WHEN pricing_engine IS NULL THEN true
    ELSE coalesce(${replacedOnce(OLD_CHECKS.calculated_price_activations_values_check, "AND pricing_currency = 'USD'", `AND pricing_currency IN ${REGISTRY_SQL} AND pricing_engine = '${R29_ENGINE}'`).trim()}, false) END`,
  },
} as const

/** Each old CHECK, kept for its v1 rows: the v2 rows are under the `…_r29_check` CHECKs instead. */
const V1_GATE: Readonly<Record<Exclude<CheckName, 'gold_quotes_usd_per_gram_check'>, string>> = {
  calculated_price_drafts_amounts_check: 'pricing_engine IS NULL',
  calculated_price_drafts_consistency_check: 'pricing_engine IS NULL',
  calculated_price_basis_acknowledgements_values_check: 'quote_currency IS NULL',
  calculated_price_approvals_values_check: 'pricing_engine IS NULL',
  calculated_price_activations_values_check: 'pricing_engine IS NULL',
}

// ---------------------------------------------------------------------------------------------------------------------
// The engine v2 checks every replaced guard shares: the live state against the bindings, under djs_r29_pricing_hold's
// locks. The hold has locked the rows these statements read, so they take no lock themselves.

type Bound = {
  currency: string; mode: string; quote: string; quoteRevision: string; quoteCurrency: string; quoteAmount: string; karat: string
  profile: string; profileKind: string; profileLabel: string; rateEntry: string; rateRevision: string; rateBase: string; rateQuote: string; rate: string
  rulesId: string; rulesRevision: string; increment: string
}
type Refusals = { currency: string; rules: string; quote: string; profile: string; rate: string }

/** A record's binding columns, as the guards read them (enums as text). */
const boundRecord = (r: string): Bound => ({
  currency: `${r}.pricing_currency`, mode: `${r}.gold_mode`, quote: `${r}.gold_quote_id`, quoteRevision: `${r}.quote_revision`,
  quoteCurrency: `${r}.quote_currency`, quoteAmount: `${r}.quote_amount_per_gram`, karat: `${r}.karat`, profile: `${r}.profile_id`,
  profileKind: `${r}.profile_kind`, profileLabel: `${r}.profile_label`, rateEntry: `${r}.rate_entry_id`, rateRevision: `${r}.rate_entry_revision`,
  rateBase: `${r}.rate_base`, rateQuote: `${r}.rate_quote`, rate: `${r}.rate`, rulesId: `${r}.store_rules_id`, rulesRevision: `${r}.store_rules_revision`,
  increment: `${r}.store_rules_increment`,
})
/** NEW's binding columns (a draft's or an approval's row being inserted). */
const boundNew = (karatColumn: 'karat' | 'quote_karat'): Bound => ({
  currency: 'NEW.pricing_currency', mode: 'NEW.gold_mode', quote: 'NEW.gold_quote_id', quoteRevision: 'NEW.quote_revision',
  quoteCurrency: 'NEW.quote_currency::pg_catalog.text', quoteAmount: 'NEW.quote_amount_per_gram', karat: `NEW.${karatColumn}::pg_catalog.text`,
  profile: 'NEW.profile_id', profileKind: 'NEW.profile_kind::pg_catalog.text', profileLabel: 'NEW.profile_label', rateEntry: 'NEW.rate_entry_id',
  rateRevision: 'NEW.rate_entry_revision', rateBase: 'NEW.rate_base::pg_catalog.text', rateQuote: 'NEW.rate_quote::pg_catalog.text', rate: 'NEW.rate',
  rulesId: 'NEW.store_rules_id', rulesRevision: 'NEW.store_rules_revision', increment: 'NEW.store_rules_increment',
})
/** The binding columns of a draft or an approval, selected with enums as text (for `boundRecord`). */
export const BINDING_SELECT = `pricing_currency, gold_mode, gold_quote_id, quote_revision, quote_currency::pg_catalog.text AS quote_currency, quote_amount_per_gram,
             profile_id, profile_kind::pg_catalog.text AS profile_kind, profile_label, rate_entry_id, rate_entry_revision, rate_base::pg_catalog.text AS rate_base,
             rate_quote::pg_catalog.text AS rate_quote, rate, store_rules_id, store_rules_revision, store_rules_increment`
const BINDING_COLUMNS = ['pricing_engine', 'gold_mode', 'quote_currency', 'quote_amount_per_gram', 'profile_id', 'profile_kind', 'profile_label', 'rate_entry_id',
  'rate_entry_revision', 'rate_base', 'rate_quote', 'rate', 'store_rules_id', 'store_rules_revision', 'store_rules_increment'] as const
/** What an approval copies from its draft, and an activation finds equal: the quote's id and revision and every binding. */
const COMPARED_BINDINGS = ['gold_quote_id', 'quote_revision', ...BINDING_COLUMNS.filter((c) => c !== 'pricing_engine')] as const
/** `left` and `right` differ on any compared binding (both records selected with BINDING_SELECT, or NEW with casts). */
const bindingDiffers = (left: string, right: (column: string) => string, indent: string) => COMPARED_BINDINGS
  .map((c) => `${left}.${c} IS DISTINCT FROM ${right(c)}`).join(`\n${indent}OR `)
const newColumn = (c: string) => (['quote_currency', 'profile_kind', 'rate_base', 'rate_quote'].includes(c) ? `NEW.${c}::pg_catalog.text` : `NEW.${c}`)

function raise(message: string, constraint: string): string {
  return `RAISE EXCEPTION '${message}' USING ERRCODE = '23514', CONSTRAINT = '${constraint}';`
}

/**
 * The live state against `b`: the store currency; the store rules' k for the selling currency (and, at the draft only,
 * `exactRules`, the active revision itself); the quote, active and as bound; in converted mode the profile, active, and
 * the rate entry, active, of that profile, for (quote currency → selling currency), as bound.
 */
function v2Checks(b: Bound, refuse: Refusals, exactRules: boolean, pad: string): string {
  const lines = [
    `-- R29-S3b · engine v2: the store currency, the store rules' k, the quote, the profile and the rate, as bound.`,
    `SELECT s.currency::pg_catalog.text INTO r29_store FROM public.store_currency s WHERE s.id = 1;`,
    `IF r29_store IS DISTINCT FROM ${b.currency} THEN`,
    `  ${raise('a v2 calculated price needs the store to sell in its pricing currency', refuse.currency)}`,
    `END IF;`,
    `SELECT r.id, r.revision, r.increments INTO r29_rules FROM public.store_pricing_rule_revisions r WHERE r.superseded_at IS NULL;`,
    `r29_k := CASE WHEN r29_rules.id IS NULL THEN 1 ELSE coalesce((r29_rules.increments ->> ${b.currency})::pg_catalog.int4, 1) END;`,
    `IF r29_k IS DISTINCT FROM ${b.increment}${exactRules ? ` OR r29_rules.id IS DISTINCT FROM ${b.rulesId} OR r29_rules.revision IS DISTINCT FROM ${b.rulesRevision}` : ''} THEN`,
    `  ${raise(exactRules ? 'a v2 draft binds the active store pricing rules and their k' : 'the store rounding rule of the selling currency changed (store_rounding_changed)', refuse.rules)}`,
    `END IF;`,
    `SELECT q.karat::pg_catalog.text AS karat, coalesce(q.currency::pg_catalog.text, 'USD') AS currency, q.revision, coalesce(q.amount_per_gram, q.usd_per_gram) AS amount, q.superseded_at`,
    `  INTO r29_quote FROM public.gold_quotes q WHERE q.id = ${b.quote};`,
    `IF NOT FOUND OR r29_quote.superseded_at IS NOT NULL OR r29_quote.karat IS DISTINCT FROM ${b.karat} OR r29_quote.currency IS DISTINCT FROM ${b.quoteCurrency}`,
    `   OR r29_quote.revision IS DISTINCT FROM ${b.quoteRevision} OR r29_quote.amount IS DISTINCT FROM ${b.quoteAmount}`,
    `   OR (${b.mode} = 'direct' AND r29_quote.currency IS DISTINCT FROM ${b.currency}) THEN`,
    `  ${raise('a v2 calculated price needs its gold quote to be active, as bound (quote_changed)', refuse.quote)}`,
    `END IF;`,
    `IF ${b.mode} IS DISTINCT FROM 'direct' THEN`,
    `  SELECT p.kind::pg_catalog.text AS kind, p.label, p.deactivated_at INTO r29_profile FROM public.exchange_rate_profiles p WHERE p.id = ${b.profile};`,
    `  IF NOT FOUND OR r29_profile.deactivated_at IS NOT NULL OR r29_profile.kind IS DISTINCT FROM ${b.profileKind} OR r29_profile.label IS DISTINCT FROM ${b.profileLabel} THEN`,
    `    ${raise('a converted price needs its exchange-rate profile to be active, as bound (profile_changed)', refuse.profile)}`,
    `  END IF;`,
    `  SELECT e.profile_id, e.base_currency::pg_catalog.text AS base, e.quote_currency::pg_catalog.text AS quote, e.rate, e.revision, e.superseded_at`,
    `    INTO r29_rate FROM public.exchange_rates e WHERE e.id = ${b.rateEntry};`,
    `  IF NOT FOUND OR r29_rate.superseded_at IS NOT NULL OR r29_rate.profile_id IS DISTINCT FROM ${b.profile}`,
    `     OR r29_rate.base IS DISTINCT FROM ${b.quoteCurrency} OR r29_rate.base IS DISTINCT FROM ${b.rateBase}`,
    `     OR r29_rate.quote IS DISTINCT FROM ${b.currency} OR r29_rate.quote IS DISTINCT FROM ${b.rateQuote}`,
    `     OR r29_rate.rate IS DISTINCT FROM ${b.rate} OR r29_rate.revision IS DISTINCT FROM ${b.rateRevision} THEN`,
    `    ${raise('a converted price needs its profile\'\'s active rate for the pair, as bound (rate_changed)', refuse.rate)}`,
    `  END IF;`,
    `END IF;`,
  ]
  return lines.map((l) => pad + l).join('\n')
}

/** A v2 row needs file 19's pricing hold, refused when it is not callable, before any v2 column is read. */
function holdRequired(pad: string): string {
  return [
    `-- R29-S3b · Q1 A: a v2 row needs file 19's pricing hold; refused without it.`,
    `IF NOT ${R29_HOLD_CALLABLE} THEN`,
    `  ${HOLD_MISSING}`,
    `END IF;`,
  ].map((l) => pad + l).join('\n')
}

/** The hold's locks, in lock order: product → store currency → store rules → gold quote → profile → rate entry. */
function holdCall(product: string, share: boolean, quote: string, profile: string, rate: string, pad: string): string {
  return `${pad}PERFORM public.djs_r29_pricing_hold(${product}, ${share}, ${quote}, ${profile}, ${rate});`
}

/** Both, where NEW names the bound rows. */
function v2Hold(product: string, share: boolean, quote: string, profile: string, rate: string, pad: string): string {
  return `${holdRequired(pad)}\n${holdCall(product, share, quote, profile, rate, pad)}`
}

const R29_DECLARE = `    r29_bound record;
    r29_store text;
    r29_rules record;
    r29_k integer;
    r29_quote record;
    r29_profile record;
    r29_rate record;`

const DRAFT_REFUSALS: Refusals = { currency: 'djs_calc_draft_currency', rules: 'djs_calc_draft_store_rules', quote: 'djs_calc_draft_quote', profile: 'djs_calc_draft_profile', rate: 'djs_calc_draft_rate' }
const REVIEW_REFUSALS: Refusals = { currency: 'djs_overlap_review_currency', rules: 'djs_overlap_review_store_rules', quote: 'djs_overlap_review_quote', profile: 'djs_overlap_review_profile', rate: 'djs_overlap_review_rate' }
const ACK_REFUSALS: Refusals = { currency: 'djs_basis_ack_currency', rules: 'djs_basis_ack_store_rules', quote: 'djs_basis_ack_quote', profile: 'djs_basis_ack_profile', rate: 'djs_basis_ack_rate' }
const APPROVAL_REFUSALS: Refusals = { currency: 'djs_calc_approval_currency', rules: 'djs_calc_approval_store_rounding_changed', quote: 'djs_calc_approval_quote', profile: 'djs_calc_approval_profile_changed', rate: 'djs_calc_approval_rate_changed' }
const ACTIVATION_REFUSALS: Refusals = { currency: 'djs_calc_activation_currency', rules: 'djs_calc_activation_store_rounding_changed', quote: 'djs_calc_activation_quote', profile: 'djs_calc_activation_profile_changed', rate: 'djs_calc_activation_rate_changed' }
const PUBLICATION_REFUSALS: Refusals = { currency: 'djs_calc_price_publish', rules: 'djs_calc_price_store_rounding_changed', quote: 'djs_calc_price_publish', profile: 'djs_calc_price_profile_changed', rate: 'djs_calc_price_rate_changed' }

// ---------------------------------------------------------------------------------------------------------------------
// The new guard bodies (prosrc). The v1 branches are the approved texts with only the NULL-safe edits the header lists.

const goldQuoteGuard = `
  DECLARE
    previous record;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'gold quotes cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_gold_quote_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new gold quote must be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_gold_quote_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate a quote.
      NEW.created_at := instant;
      NEW.updated_at := instant;
      IF NEW.supersedes_id IS NULL THEN
        -- R29-S3b (C2): one chain per (karat, currency); the legacy USD form is currency NULL, and NULL counts as one value.
        PERFORM 1 FROM public.gold_quotes WHERE karat = NEW.karat AND currency IS NOT DISTINCT FROM NEW.currency;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first quote reports the same error.
          RAISE EXCEPTION 'this karat already has a gold quote in this currency' USING ERRCODE = '23505', CONSTRAINT = 'djs_gold_quote_first';
        END IF;
      ELSE
        -- A successor keeps its karat and its currency (C2): never a cross-currency successor.
        SELECT karat, currency, revision, superseded_at, created_at INTO previous FROM public.gold_quotes WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.karat <> NEW.karat OR previous.currency IS DISTINCT FROM NEW.currency OR NEW.revision <> previous.revision + 1
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a replacement must supersede its chain''s active quote in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_gold_quote_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding an active quote, once.
    -- Whole-row comparison, so a column added later (currency, amount_per_gram) is immutable too.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'gold quotes are immutable; only superseding the active quote is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_gold_quote_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END `

const draftGuard = `
  DECLARE
    previous record;
    quote record;
    store text;
${R29_DECLARE}
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'calculated-price drafts cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new calculated-price draft must be current' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate a draft.
      NEW.created_at := instant;
      NEW.updated_at := instant;
      IF NEW.pricing_engine IS NULL THEN
      -- Engine v1, exactly V2-00's rules (NULL-safe, R29-S3b C2).
      -- No FX: a USD calculation exists only while the store sells in USD. FOR SHARE holds the setting until commit.
      IF ${HOLD_040_CALLABLE} THEN
        -- V2-00 acceptance: 040's reviewed pricing hold takes the row locks the staged runtime cannot take itself.
        IF NEW.product_id IS NOT NULL THEN
          PERFORM public.djs_runtime_pricing_hold(NEW.product_id, false, true);
        END IF;
        SELECT currency::text INTO store FROM public.store_currency WHERE id = 1;
      ELSE
        SELECT currency::text INTO store FROM public.store_currency WHERE id = 1 FOR SHARE;
      END IF;
      IF store IS DISTINCT FROM 'USD' THEN
        RAISE EXCEPTION 'calculated-price drafts need a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_currency';
      END IF;
      -- The bound quote must be the active quote of exactly this karat, as stored, in the legacy USD form. FOR SHARE makes
      -- a concurrent supersession wait for this transaction, or makes this one see the supersession and refuse.
      SELECT karat::text AS karat, currency, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = NEW.gold_quote_id FOR SHARE;
      IF NOT FOUND OR quote.superseded_at IS NOT NULL OR quote.currency IS NOT NULL OR quote.karat IS DISTINCT FROM NEW.karat::text
         OR quote.revision IS DISTINCT FROM NEW.quote_revision OR quote.usd_per_gram IS DISTINCT FROM NEW.quote_usd_per_gram THEN
        RAISE EXCEPTION 'a calculated-price draft must use the active gold quote of its karat' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_quote';
      END IF;
      ELSE
${v2Hold('NEW.product_id', false, 'NEW.gold_quote_id', 'NEW.profile_id', 'NEW.rate_entry_id', '        ')}
${v2Checks(boundNew('karat'), DRAFT_REFUSALS, true, '        ')}
      END IF;
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.calculated_price_drafts WHERE product_id = NEW.product_id;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first draft reports the same error.
          RAISE EXCEPTION 'this product already has a calculated-price draft' USING ERRCODE = '23505', CONSTRAINT = 'djs_calc_draft_first';
        END IF;
      ELSE
        SELECT product_id, revision, superseded_at, created_at INTO previous FROM public.calculated_price_drafts WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.product_id <> NEW.product_id OR NEW.revision <> previous.revision + 1
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a new draft must supersede its product''s current draft in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the current draft, once.
    -- Whole-row comparison, so a column added later is immutable too, and the
    -- SET NULL of a deleted product, quote or author is refused here.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'calculated-price drafts are immutable; only superseding the current draft is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_draft_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END `

const DRAFT_V2_SELECT = `SELECT product_id, revision, calculation_digest, superseded_at, karat::text AS karat, canonical_inputs, below_valuation_basis, evidence, pricing_engine,
             ${BINDING_SELECT}
        INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;`

const reviewGuard = `
  DECLARE
    bound_quote integer;
    quote_found boolean;
    draft record;
    quote record;
    previous record;
${R29_DECLARE}
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'overlap reviews cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new overlap review must be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate a review.
      NEW.created_at := instant;
      NEW.updated_at := instant;
      -- R29-S3b: the draft's engine and bindings never change (its guard), so they are read once without a lock.
      SELECT d.pricing_engine, d.gold_quote_id, d.profile_id, d.rate_entry_id INTO r29_bound FROM public.calculated_price_drafts d WHERE d.id = NEW.draft_id;
      IF r29_bound.pricing_engine IS NULL THEN
      -- Locks in the order every calculated-price writer uses: the gold quote, then the draft. A draft's quote
      -- binding never changes, so it is read once without a lock to find the quote.
      SELECT gold_quote_id INTO bound_quote FROM public.calculated_price_drafts WHERE id = NEW.draft_id;
      -- The draft's gold quote must still be the active quote of its karat, as bound (compared after the draft is read).
      SELECT karat::text AS karat, currency, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = bound_quote FOR SHARE;
      quote_found := FOUND;
      -- The reviewed draft must be its product's current draft, at exactly the reviewed revision and digest.
      -- FOR SHARE makes a concurrent draft save wait for this transaction, or makes this one see the new revision and refuse.
      SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat, canonical_inputs
        INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
         OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest THEN
        RAISE EXCEPTION 'an overlap review must bind to its product''s current draft, revision and digest' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_draft';
      END IF;
      IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.currency IS NOT NULL OR quote.karat IS DISTINCT FROM draft.karat
         OR quote.revision IS DISTINCT FROM draft.quote_revision OR quote.usd_per_gram IS DISTINCT FROM draft.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an overlap review needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_quote';
      END IF;
      ELSE
${v2Hold('NEW.product_id', false, 'r29_bound.gold_quote_id', 'r29_bound.profile_id', 'r29_bound.rate_entry_id', '        ')}
        ${DRAFT_V2_SELECT}
        IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
           OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest THEN
          RAISE EXCEPTION 'an overlap review must bind to its product''s current draft, revision and digest' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_draft';
        END IF;
${v2Checks(boundRecord('draft'), REVIEW_REFUSALS, false, '        ')}
      END IF;
      -- The line must be one the draft has: an itemized charge carries that charge's canonical identity key.
      IF NEW.line <> trunc(NEW.line) OR NEW.line > jsonb_array_length(draft.canonical_inputs->'charges')
         OR (NEW.line >= 1 AND (draft.canonical_inputs->'charges'->((NEW.line - 1)::int)->>'identityKey') IS DISTINCT FROM NEW.identity_key) THEN
        RAISE EXCEPTION 'an overlap review must name a line of the draft with its identity' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_line';
      END IF;
      -- The making scope may include only this draft's charges, each once.
      IF NEW.line = 0 AND (
           EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.making_included_keys) AS included(value)
                   WHERE jsonb_typeof(included.value) <> 'string'
                      OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(draft.canonical_inputs->'charges') AS charge(value)
                                     WHERE charge.value->>'identityKey' = included.value #>> '{}'))
           OR (SELECT count(*) FROM jsonb_array_elements(NEW.making_included_keys)) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements(NEW.making_included_keys))) THEN
        RAISE EXCEPTION 'a making scope may include only this draft''s charges, each once' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_line';
      END IF;
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE draft_id = NEW.draft_id AND line = NEW.line AND superseded_at IS NULL;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first review reports the same error.
          RAISE EXCEPTION 'this line already has a live overlap review' USING ERRCODE = '23505', CONSTRAINT = 'djs_overlap_review_first';
        END IF;
      ELSE
        SELECT draft_id, line, superseded_at, created_at INTO previous FROM public.calculated_price_overlap_reviews WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.draft_id IS DISTINCT FROM NEW.draft_id OR previous.line <> NEW.line
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a new review must supersede its line''s live review in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the live review, once.
    -- Whole-row comparison, so a column added later is immutable too, and the
    -- SET NULL of a deleted product, draft or user is refused here.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'overlap reviews are immutable; only superseding the live review is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END `

const ackGuard = `
  DECLARE
    draft record;
    quote record;
${R29_DECLARE}
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    -- Immutable: no update (including the SET NULL of a deleted product, draft, quote or user) and no delete.
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'below-basis acknowledgements are immutable' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_guard';
    END IF;
    NEW.created_at := instant;
    NEW.updated_at := instant;
    IF NEW.quote_currency IS NULL THEN
    -- Engine v1 (R29-S3b: NULL-safe, a legacy USD quote and a v1 draft only).
    -- The bound quote must still be the active quote of its karat, as bound. Locked before the draft,
    -- the order every calculated-price writer uses (quote, then draft).
    SELECT karat::text AS karat, currency, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = NEW.gold_quote_id FOR SHARE;
    IF NOT FOUND OR quote.superseded_at IS NOT NULL OR quote.currency IS NOT NULL OR quote.karat IS DISTINCT FROM NEW.quote_karat::text
       OR quote.revision IS DISTINCT FROM NEW.quote_revision OR quote.usd_per_gram IS DISTINCT FROM NEW.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an acknowledgement needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_quote';
    END IF;
    -- The acknowledged draft must be its product's current draft, with exactly this revision, digest and quote binding.
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat, below_valuation_basis, evidence, pricing_engine
      INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id OR draft.pricing_engine IS NOT NULL
       OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM NEW.gold_quote_id OR draft.karat IS DISTINCT FROM NEW.quote_karat::text
       OR draft.quote_revision IS DISTINCT FROM NEW.quote_revision OR draft.quote_usd_per_gram IS DISTINCT FROM NEW.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an acknowledgement must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_draft';
    END IF;
    ELSE
${holdRequired('      ')}
      SELECT d.profile_id, d.rate_entry_id INTO r29_bound FROM public.calculated_price_drafts d WHERE d.id = NEW.draft_id;
${holdCall('NEW.product_id', false, 'NEW.gold_quote_id', 'r29_bound.profile_id', 'r29_bound.rate_entry_id', '      ')}
      ${DRAFT_V2_SELECT}
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id OR draft.pricing_engine IS NULL
         OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
         OR draft.gold_quote_id IS DISTINCT FROM NEW.gold_quote_id OR draft.karat IS DISTINCT FROM NEW.quote_karat::text
         OR draft.quote_revision IS DISTINCT FROM NEW.quote_revision OR draft.quote_currency IS DISTINCT FROM NEW.quote_currency::pg_catalog.text
         OR draft.quote_amount_per_gram IS DISTINCT FROM NEW.quote_amount_per_gram OR NEW.quote_usd_per_gram IS NOT NULL THEN
        RAISE EXCEPTION 'an acknowledgement must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_draft';
      END IF;
${v2Checks(boundRecord('draft'), ACK_REFUSALS, false, '      ')}
    END IF;
    -- Only below the valuation basis, with the draft's exact stored basis and net.
    IF draft.below_valuation_basis IS NOT TRUE OR draft.evidence->>'valuationBasis' IS DISTINCT FROM NEW.valuation_basis
       OR draft.evidence->>'exactNet' IS DISTINCT FROM NEW.exact_net THEN
      RAISE EXCEPTION 'an acknowledgement needs a draft below its valuation basis, with its exact basis and net' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_basis';
    END IF;
    RETURN NEW;
  END `

const approvalGuard = `
  DECLARE
    product record;
    setting record;
    draft record;
    quote record;
    quote_found boolean;
    acknowledgement record;
    approver record;
    previous record;
    charges jsonb;
    line_count integer;
    review_ids bigint[];
    matching integer;
${R29_DECLARE}
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'calculated-price approvals cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new approval must be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate an approval.
      NEW.created_at := instant;
      NEW.updated_at := instant;

      IF NEW.pricing_engine IS NULL THEN
      -- Engine v1, exactly V2-00's steps 1 to 3 (NULL-safe, R29-S3b C2).
      -- 1. The product row, FOR SHARE: a concurrent publish, hide or price edit waits for this transaction.
      --    V2-00 acceptance: where 040's reviewed pricing hold is callable, it locks the product row and the store-currency
      --    row FOR SHARE here (the staged runtime cannot lock them itself), and the two reads below take no lock.
      IF ${HOLD_040_CALLABLE} THEN
        IF NEW.product_id IS NOT NULL THEN
          PERFORM public.djs_runtime_pricing_hold(NEW.product_id, true, true);
        END IF;
      ELSE
        PERFORM 1 FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
      END IF;
      SELECT _status::text AS status, pricing_method::text AS pricing_method, price_minor, custom_price_minor, currency::text AS currency
        INTO product FROM public.jewelry_products WHERE id = NEW.product_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an approval needs its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
      END IF;
      -- 2. The store sells in USD: a calculated price exists only in USD.
      IF ${HOLD_040_CALLABLE} THEN
        SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1;
      ELSE
        SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
      END IF;
      IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
        RAISE EXCEPTION 'an approval needs a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_currency';
      END IF;
      -- 3. The quote, then the draft, FOR SHARE: the draft must be its product's current draft at exactly the approved
      --    revision, digest and quote binding, and the quote still the active quote of its karat, as bound.
      SELECT karat::text AS karat, currency, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = NEW.gold_quote_id FOR SHARE;
      quote_found := FOUND;
      SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat,
             canonical_inputs, evidence, pricing_currency, net_minor, tax_minor, gross_minor, below_valuation_basis, legal_tax_rule,
             pricing_engine, quote_currency::pg_catalog.text AS quote_currency, quote_amount_per_gram
        INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id OR draft.pricing_engine IS NOT NULL
         OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
         OR draft.gold_quote_id IS DISTINCT FROM NEW.gold_quote_id OR draft.karat IS DISTINCT FROM NEW.quote_karat::text
         OR draft.quote_revision IS DISTINCT FROM NEW.quote_revision OR draft.quote_usd_per_gram IS DISTINCT FROM NEW.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an approval must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
      END IF;
      IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.currency IS NOT NULL OR quote.karat IS DISTINCT FROM draft.karat
         OR quote.revision IS DISTINCT FROM draft.quote_revision OR quote.usd_per_gram IS DISTINCT FROM draft.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an approval needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_quote';
      END IF;
      ELSE
${v2Hold('NEW.product_id', true, 'NEW.gold_quote_id', 'NEW.profile_id', 'NEW.rate_entry_id', '        ')}
        SELECT _status::text AS status, pricing_method::text AS pricing_method, price_minor, custom_price_minor, currency::text AS currency
          INTO product FROM public.jewelry_products WHERE id = NEW.product_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'an approval needs its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
        END IF;
        -- The draft, FOR SHARE after the hold's locks: its product's current draft, at exactly the approved revision and
        -- digest, with every binding the approval copies.
        SELECT product_id, revision, calculation_digest, superseded_at, quote_usd_per_gram, karat::text AS karat,
               canonical_inputs, evidence, net_minor, tax_minor, gross_minor, below_valuation_basis, legal_tax_rule, pricing_engine,
               ${BINDING_SELECT}
          INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
        IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
           OR draft.pricing_engine IS DISTINCT FROM NEW.pricing_engine
           OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
           OR draft.karat IS DISTINCT FROM NEW.quote_karat::text
           OR ${bindingDiffers('draft', newColumn, '           ')} THEN
          RAISE EXCEPTION 'an approval must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
        END IF;
${v2Checks(boundNew('quote_karat'), APPROVAL_REFUSALS, false, '        ')}
      END IF;
      -- The approved values are the draft's: amounts, the canonical tax mode and rate, the legal tax rule, the basis flag.
      IF NEW.pricing_currency IS DISTINCT FROM draft.pricing_currency OR NEW.net_minor IS DISTINCT FROM draft.net_minor
         OR NEW.tax_minor IS DISTINCT FROM draft.tax_minor OR NEW.gross_minor IS DISTINCT FROM draft.gross_minor
         OR NEW.tax_mode IS DISTINCT FROM draft.canonical_inputs->'tax'->>'mode'
         OR NEW.tax_rate_percent IS DISTINCT FROM draft.canonical_inputs->'tax'->>'ratePercent'
         OR NEW.legal_tax_rule IS DISTINCT FROM draft.legal_tax_rule OR NEW.below_valuation_basis IS DISTINCT FROM draft.below_valuation_basis THEN
        RAISE EXCEPTION 'an approval must copy the draft''s amounts, tax inputs, legal tax rule and basis flag' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_values';
      END IF;
      -- 4. The acknowledgement, exactly when below the basis, bound to this calculation with the draft's exact basis and net.
      IF draft.below_valuation_basis THEN
        SELECT draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram, valuation_basis, exact_net,
               quote_currency::pg_catalog.text AS quote_currency, quote_amount_per_gram
          INTO acknowledgement FROM public.calculated_price_basis_acknowledgements WHERE id = NEW.basis_acknowledgement_id;
        IF NOT FOUND OR acknowledgement.draft_id IS DISTINCT FROM NEW.draft_id OR acknowledgement.draft_revision <> draft.revision
           OR acknowledgement.calculation_digest <> draft.calculation_digest OR acknowledgement.gold_quote_id IS DISTINCT FROM draft.gold_quote_id
           OR acknowledgement.karat IS DISTINCT FROM draft.karat OR acknowledgement.quote_revision IS DISTINCT FROM draft.quote_revision
           OR acknowledgement.quote_usd_per_gram IS DISTINCT FROM draft.quote_usd_per_gram
           OR acknowledgement.quote_currency IS DISTINCT FROM draft.quote_currency OR acknowledgement.quote_amount_per_gram IS DISTINCT FROM draft.quote_amount_per_gram
           OR acknowledgement.valuation_basis IS DISTINCT FROM draft.evidence->>'valuationBasis'
           OR acknowledgement.exact_net IS DISTINCT FROM draft.evidence->>'exactNet' THEN
          RAISE EXCEPTION 'a below-basis approval needs this calculation''s acknowledgement' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_acknowledgement';
        END IF;
      ELSIF NEW.basis_acknowledgement_id IS NOT NULL THEN
        RAISE EXCEPTION 'an approval at or above the basis names no acknowledgement' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_acknowledgement';
      END IF;
      -- 5. The reviews: element i is the live review of line i (0 = making) of this draft, revision and digest, with the
      --    line's identity, resolved: a "none" or "specified" making scope that includes no charge, every charge "distinct".
      charges := draft.canonical_inputs->'charges';
      IF jsonb_typeof(charges) IS DISTINCT FROM 'array' OR jsonb_typeof(NEW.overlap_review_ids) IS DISTINCT FROM 'array'
         OR jsonb_array_length(NEW.overlap_review_ids) <> jsonb_array_length(charges) + 1
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.overlap_review_ids) AS element(value)
                    WHERE jsonb_typeof(element.value) <> 'number' OR (element.value #>> '{}') !~ '^[1-9][0-9]{0,9}$') THEN
        RAISE EXCEPTION 'an approval names one review per line of its draft' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_reviews';
      END IF;
      line_count := jsonb_array_length(charges) + 1;
      review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(NEW.overlap_review_ids) AS element(value));
      PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
      SELECT count(*) INTO matching
        FROM jsonb_array_elements(NEW.overlap_review_ids) WITH ORDINALITY AS element(value, position)
        JOIN public.calculated_price_overlap_reviews review ON review.id = (element.value #>> '{}')::bigint
       WHERE review.draft_id = NEW.draft_id AND review.draft_revision = draft.revision AND review.calculation_digest = draft.calculation_digest
         AND review.superseded_at IS NULL AND review.line = element.position - 1
         AND review.identity_key IS NOT DISTINCT FROM (CASE WHEN element.position = 1 THEN 'making' ELSE charges->((element.position - 2)::int)->>'identityKey' END)
         AND (CASE WHEN element.position = 1
                THEN review.decision IS NULL AND review.making_scope::text IN ('none', 'specified') AND review.making_included_keys = '[]'::jsonb
                ELSE review.making_scope IS NULL AND review.decision::text = 'distinct' END);
      IF matching <> line_count THEN
        RAISE EXCEPTION 'every line of an approved draft needs its live, resolved review' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_reviews';
      END IF;
      -- 6. The selling-price facts it leaves in place are the product row's, raw (AP-5).
      IF product.status IS DISTINCT FROM NEW.selling_status OR product.pricing_method IS DISTINCT FROM NEW.selling_pricing_method
         OR product.price_minor IS DISTINCT FROM NEW.selling_price_minor OR product.custom_price_minor IS DISTINCT FROM NEW.selling_custom_price_minor
         OR product.currency IS DISTINCT FROM NEW.selling_currency THEN
        RAISE EXCEPTION 'an approval must bind the product''s selling-price facts' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_selling';
      END IF;
      -- 7. The approver is an active owner, approving through one of that owner's existing sessions, signed in when recorded.
      SELECT role::text AS role, active INTO approver FROM public.users WHERE id = NEW.approved_by_id;
      IF NOT FOUND OR approver.active IS NOT TRUE OR approver.role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'an approval needs an active owner' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_approver';
      END IF;
      PERFORM 1 FROM public.users_sessions
        WHERE _parent_id = NEW.approved_by_id AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = NEW.auth_session_ref AND created_at = NEW.auth_signed_in_at;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an approval needs one of its approver''s sessions' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_session';
      END IF;
      -- 8. A first approval only while none is live; a successor only for the draft's live approval, superseded in this transaction.
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.calculated_price_approvals WHERE draft_id = NEW.draft_id AND superseded_at IS NULL;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first approval reports the same error.
          RAISE EXCEPTION 'this draft already has a live approval' USING ERRCODE = '23505', CONSTRAINT = 'djs_calc_approval_first';
        END IF;
      ELSE
        SELECT draft_id, superseded_at, created_at INTO previous FROM public.calculated_price_approvals WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.draft_id IS DISTINCT FROM NEW.draft_id OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a new approval must supersede its draft''s live approval in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the live approval, once. Whole-row comparison, so a column
    -- added later is immutable too, and the SET NULL of a deleted product, draft, quote, acknowledgement or user is refused.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'calculated-price approvals are immutable; only superseding the live approval is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END `

const activationGuard = `
  DECLARE
    product record;
    setting record;
    approval record;
    draft record;
    quote record;
    quote_found boolean;
    activator record;
    review_ids bigint[];
    live_reviews integer;
    legacy boolean;
    r29_engine text;
${R29_DECLARE}
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'calculated-price activations cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_guard';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      -- Includes the SET NULL of a deleted product, approval or user: what an activation references cannot be deleted.
      RAISE EXCEPTION 'calculated-price activations are immutable' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_guard';
    END IF;
    -- The database owns the time.
    NEW.created_at := instant;
    NEW.updated_at := instant;
    -- The product row, FOR SHARE: the facts on sale; a concurrent publish or hide waits.
    SELECT _status::text AS status, pricing_method::text AS pricing_method, price_minor, custom_price_minor, calculated_price_minor, currency::text AS currency
      INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    -- R29-S3b: v1 or v2, by the approval's legacy quote column, which a v1 approval holds and a v2 one never does (its
    -- CHECKs), and which djs_product_editor already reads. Immutable, read without a lock; no approval reads as v1.
    SELECT quote_usd_per_gram IS NOT NULL INTO legacy FROM public.calculated_price_approvals WHERE id = NEW.approval_id;
    IF legacy IS NOT FALSE THEN
    -- Engine v1, exactly today's rules (NULL-safe, R29-S3b C2); a v1 activation states no engine.
    SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
    IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION 'an activation needs a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_currency';
    END IF;
    SELECT product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram,
           pricing_currency, gross_minor, overlap_review_ids, selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor,
           selling_calculated_price_minor, selling_currency
      INTO approval FROM public.calculated_price_approvals WHERE id = NEW.approval_id;
    IF NOT FOUND OR approval.product_id IS DISTINCT FROM NEW.product_id THEN
      RAISE EXCEPTION 'an activation needs an approval of its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = approval.gold_quote_id FOR SHARE;
    quote_found := FOUND;
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat
      INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
       OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM approval.gold_quote_id OR draft.karat IS DISTINCT FROM approval.karat
       OR draft.quote_revision IS DISTINCT FROM approval.quote_revision OR draft.quote_usd_per_gram IS DISTINCT FROM approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an activation needs its approval''s draft to be the product''s current draft' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_draft';
    END IF;
    IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat IS DISTINCT FROM approval.karat
       OR quote.revision IS DISTINCT FROM approval.quote_revision OR quote.usd_per_gram IS DISTINCT FROM approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an activation needs its approval''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_quote';
    END IF;
    ELSE
${holdRequired('      ')}
      SELECT product_id, draft_id, draft_revision, calculation_digest, quote_karat::text AS karat, quote_usd_per_gram, gross_minor, overlap_review_ids,
             selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor, selling_calculated_price_minor, selling_currency,
             pricing_engine, ${BINDING_SELECT}
        INTO approval FROM public.calculated_price_approvals WHERE id = NEW.approval_id;
      IF NOT FOUND OR approval.product_id IS DISTINCT FROM NEW.product_id THEN
        RAISE EXCEPTION 'an activation needs an approval of its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
      END IF;
      r29_engine := approval.pricing_engine;
${holdCall('NEW.product_id', true, 'approval.gold_quote_id', 'approval.profile_id', 'approval.rate_entry_id', '      ')}
${v2Checks(boundRecord('approval'), ACTIVATION_REFUSALS, false, '      ')}
      SELECT product_id, revision, calculation_digest, superseded_at, karat::text AS karat, pricing_engine, ${BINDING_SELECT}
        INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
         OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
         OR draft.karat IS DISTINCT FROM approval.karat OR draft.pricing_engine IS DISTINCT FROM approval.pricing_engine
         OR ${bindingDiffers('draft', (c) => `approval.${c}`, '         ')} THEN
        RAISE EXCEPTION 'an activation needs its approval''s draft to be the product''s current draft' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_draft';
      END IF;
    END IF;
    review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(approval.overlap_review_ids) AS element(value));
    PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
    SELECT count(*) INTO live_reviews FROM public.calculated_price_overlap_reviews
     WHERE id = ANY (review_ids) AND draft_id = approval.draft_id AND superseded_at IS NULL;
    IF live_reviews <> cardinality(review_ids) THEN
      RAISE EXCEPTION 'an activation needs its approval''s reviews to be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_reviews';
    END IF;
    PERFORM 1 FROM public.calculated_price_approvals WHERE id = NEW.approval_id AND superseded_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs a live approval' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    -- Nothing was put on sale or hidden since the approval: its selling facts are still the product row's, raw (AP-5).
    IF approval.selling_status IS DISTINCT FROM product.status OR approval.selling_pricing_method IS DISTINCT FROM product.pricing_method
       OR approval.selling_price_minor IS DISTINCT FROM product.price_minor OR approval.selling_custom_price_minor IS DISTINCT FROM product.custom_price_minor
       OR approval.selling_calculated_price_minor IS DISTINCT FROM product.calculated_price_minor OR approval.selling_currency IS DISTINCT FROM product.currency THEN
      RAISE EXCEPTION 'an activation needs its approval''s selling facts to be the product''s' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_selling';
    END IF;
    -- The amount is the approval's gross, in its pricing currency (P5-2): USD and no engine for v1, the approval's
    -- currency and engine for v2. The approval's own check makes gross_minor a canonical integer.
    IF NEW.amount_basis IS DISTINCT FROM 'gross' OR NEW.amount_minor IS DISTINCT FROM approval.gross_minor::numeric
       OR (legacy IS NOT FALSE AND (NEW.pricing_currency IS DISTINCT FROM 'USD' OR approval.pricing_currency IS DISTINCT FROM 'USD' OR NEW.pricing_engine IS NOT NULL))
       OR (legacy IS FALSE AND (NEW.pricing_currency IS DISTINCT FROM approval.pricing_currency OR NEW.pricing_engine IS DISTINCT FROM r29_engine)) THEN
      RAISE EXCEPTION 'an activation puts its approval''s gross amount on sale' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_amount';
    END IF;
    -- The activator: an active owner, through one of that owner's existing sessions, never used for an approval (P5-1).
    SELECT role::text AS role, active INTO activator FROM public.users WHERE id = NEW.activated_by_id;
    IF NOT FOUND OR activator.active IS NOT TRUE OR activator.role IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'an activation needs an active owner' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_activator';
    END IF;
    PERFORM 1 FROM public.users_sessions
      WHERE _parent_id = NEW.activated_by_id AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = NEW.auth_session_ref AND created_at = NEW.auth_signed_in_at;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs one of its activator''s sessions' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_session';
    END IF;
    PERFORM 1 FROM public.calculated_price_approvals WHERE auth_session_ref = NEW.auth_session_ref;
    IF FOUND THEN
      RAISE EXCEPTION 'a session that approved cannot also activate' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_session';
    END IF;
    RETURN NEW;
  END `

const priceGuard = `
  DECLARE
    method text;
    amount numeric;
    activation_ref integer;
    parent integer;
    code text;
    activation record;
    approval record;
    draft record;
    quote record;
    quote_found boolean;
    setting record;
    review_ids bigint[];
    live_reviews integer;
    legacy boolean;
    selling text;
${R29_DECLARE}
  BEGIN
    IF TG_TABLE_NAME = 'jewelry_products' THEN
      method := NEW.pricing_method::text; amount := NEW.calculated_price_minor; activation_ref := NEW.calculated_activation_id; parent := NEW.id; code := NEW.currency::text;
    ELSE
      method := NEW.version_pricing_method::text; amount := NEW.version_calculated_price_minor; activation_ref := NEW.version_calculated_activation_id; parent := NEW.parent_id; code := NEW.version_currency::text;
    END IF;
    IF method IS DISTINCT FROM 'calculated' THEN
      RETURN NEW;
    END IF;
    -- R29-S3b: v1 or v2, by the activation's approval (its legacy quote column: v1 holds it, v2 never does). Immutable rows,
    -- read without a lock; an unknown activation reads as v1 and is refused below as today.
    IF activation_ref IS NOT NULL THEN
      SELECT p.quote_usd_per_gram IS NOT NULL, p.pricing_currency INTO legacy, selling
        FROM public.calculated_price_activations a JOIN public.calculated_price_approvals p ON p.id = a.approval_id WHERE a.id = activation_ref;
    END IF;
    IF amount IS NULL OR amount < 1 OR amount > 9007199254740991 OR amount <> trunc(amount) OR activation_ref IS NULL
       OR (legacy IS NOT FALSE AND code IS DISTINCT FROM 'USD') OR (legacy IS FALSE AND code IS DISTINCT FROM selling) THEN
      RAISE EXCEPTION 'a calculated price needs a whole USD amount and its activation' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_guard';
    END IF;
    -- Immutable: read without a lock (the runtime role has no UPDATE on activations).
    SELECT product_id, approval_id, amount_minor INTO activation FROM public.calculated_price_activations WHERE id = activation_ref;
    IF NOT FOUND OR activation.product_id IS DISTINCT FROM parent OR activation.amount_minor IS DISTINCT FROM amount THEN
      RAISE EXCEPTION 'a calculated price must be its activation''s, for this product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_guard';
    END IF;
    -- Versions are drafts or snapshots: only the main row puts a price on sale. (Nested: a version row has no _status.)
    IF TG_TABLE_NAME <> 'jewelry_products' THEN
      RETURN NEW;
    END IF;
    IF NEW._status::text IS DISTINCT FROM 'published' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
      -- Payload publishes with INSERT ... ON CONFLICT (id) DO UPDATE, which fires BEFORE INSERT first and then, on the
      -- conflict, BEFORE UPDATE with the stored row as OLD: an existing row is checked there. Only a new row is refused.
      IF EXISTS (SELECT 1 FROM public.jewelry_products WHERE id = NEW.id) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'a product cannot be created on sale with a calculated price' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    IF OLD._status::text IS NOT DISTINCT FROM 'published' AND OLD.pricing_method::text IS NOT DISTINCT FROM 'calculated'
       AND OLD.calculated_activation_id IS NOT DISTINCT FROM NEW.calculated_activation_id AND OLD.calculated_price_minor IS NOT DISTINCT FROM NEW.calculated_price_minor THEN
      -- A content re-publication while this activation is already on sale: not a new price on sale (P5-6).
      RETURN NEW;
    END IF;
    IF legacy IS NOT FALSE THEN
    -- Engine v1, exactly today's rules (NULL-safe, R29-S3b C2).
    SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
    IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION 'a calculated price goes on sale only in a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    SELECT product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram,
           overlap_review_ids, selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor, selling_calculated_price_minor, selling_currency
      INTO approval FROM public.calculated_price_approvals WHERE id = activation.approval_id;
    IF NOT FOUND OR approval.product_id IS DISTINCT FROM parent THEN
      RAISE EXCEPTION 'a calculated price needs its approval' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = approval.gold_quote_id FOR SHARE;
    quote_found := FOUND;
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat
      INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM parent
       OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM approval.gold_quote_id OR draft.karat IS DISTINCT FROM approval.karat
       OR draft.quote_revision IS DISTINCT FROM approval.quote_revision OR draft.quote_usd_per_gram IS DISTINCT FROM approval.quote_usd_per_gram
       OR NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat IS DISTINCT FROM approval.karat
       OR quote.revision IS DISTINCT FROM approval.quote_revision OR quote.usd_per_gram IS DISTINCT FROM approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'a calculated price goes on sale only while its draft and gold quote are current' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    ELSE
      -- Engine v2 (SP-PS-3, D-11.12 A): going on sale again after hiding re-checks every binding.
${holdRequired('      ')}
      SELECT product_id, draft_id, draft_revision, calculation_digest, quote_karat::text AS karat, overlap_review_ids, selling_status, selling_pricing_method,
             selling_price_minor, selling_custom_price_minor, selling_calculated_price_minor, selling_currency, pricing_engine, ${BINDING_SELECT}
        INTO approval FROM public.calculated_price_approvals WHERE id = activation.approval_id;
      IF NOT FOUND OR approval.product_id IS DISTINCT FROM parent THEN
        RAISE EXCEPTION 'a calculated price needs its approval' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
      END IF;
${holdCall('parent', true, 'approval.gold_quote_id', 'approval.profile_id', 'approval.rate_entry_id', '      ')}
${v2Checks(boundRecord('approval'), PUBLICATION_REFUSALS, false, '      ')}
      SELECT product_id, revision, calculation_digest, superseded_at, karat::text AS karat, pricing_engine, ${BINDING_SELECT}
        INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM parent
         OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
         OR draft.karat IS DISTINCT FROM approval.karat OR draft.pricing_engine IS DISTINCT FROM approval.pricing_engine
         OR ${bindingDiffers('draft', (c) => `approval.${c}`, '         ')} THEN
        RAISE EXCEPTION 'a calculated price goes on sale only while its draft and gold quote are current' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
      END IF;
    END IF;
    review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(approval.overlap_review_ids) AS element(value));
    PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
    SELECT count(*) INTO live_reviews FROM public.calculated_price_overlap_reviews
     WHERE id = ANY (review_ids) AND draft_id = approval.draft_id AND superseded_at IS NULL;
    PERFORM 1 FROM public.calculated_price_approvals WHERE id = activation.approval_id AND superseded_at IS NULL FOR SHARE;
    IF NOT FOUND OR live_reviews <> cardinality(review_ids) THEN
      RAISE EXCEPTION 'a calculated price goes on sale only while its approval and reviews are live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    IF approval.selling_status IS DISTINCT FROM OLD._status::text OR approval.selling_pricing_method IS DISTINCT FROM OLD.pricing_method::text
       OR approval.selling_price_minor IS DISTINCT FROM OLD.price_minor OR approval.selling_custom_price_minor IS DISTINCT FROM OLD.custom_price_minor
       OR approval.selling_calculated_price_minor IS DISTINCT FROM OLD.calculated_price_minor OR approval.selling_currency IS DISTINCT FROM OLD.currency::text THEN
      RAISE EXCEPTION 'a calculated price goes on sale only in place of the price its approval left in place' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    RETURN NEW;
  END `

/** The bodies (prosrc) this migration writes, by guard. */
export const NEW_BODIES: Readonly<Record<Exclude<GuardName, 'djs_calc_approval_selling_calculated'>, string>> = {
  djs_gold_quote_guard: goldQuoteGuard,
  djs_calculated_draft_guard: draftGuard,
  djs_overlap_review_guard: reviewGuard,
  djs_basis_ack_guard: ackGuard,
  djs_calc_approval_guard: approvalGuard,
  djs_calc_activation_guard: activationGuard,
  djs_calc_price_guard: priceGuard,
}

/** `CREATE OR REPLACE FUNCTION` of one guard: invoker, the pinned search_path, the body as given. */
export function guardDefinition(fn: string, body: string, pinned: boolean): string {
  if (body.includes('$$')) throw new Error(`R29-S3b pricing chain: ${fn}'s body holds its own quote`)
  return `CREATE OR REPLACE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql${pinned ? ' SET search_path = pg_catalog, pg_temp' : ''} AS $$${body}$$;`
}

// ---------------------------------------------------------------------------------------------------------------------
// The complete-definition check (the method of src/migrations/20261115_190000_v200_pricing_guard_locks.ts): the body
// (sha256 of prosrc, carriage returns dropped) and every stored attribute; any drift refuses the whole step.

/** `config`: a SQL boolean over `actual.config` (pg_proc.proconfig) that the definition must satisfy. */
function definitionCheck(expected: ReadonlyArray<{ fn: string; body: string }>, config: string, when: string): string {
  for (const e of expected) if (!/^[0-9a-f]{64}$/.test(e.body) || !/^[a-z_]+$/.test(e.fn)) throw new Error('R29-S3b pricing chain: a definition check needs a guard name and a body sha256')
  const rows = expected.map((e) => `('public.${e.fn}()', '${e.body}')`).join(', ')
  return `FOR guard IN SELECT * FROM (VALUES ${rows}) AS g(fn, body) LOOP
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.replace(p.prosrc, pg_catalog.chr(13), ''), 'UTF8')), 'hex') AS body,
           (l.lanname = 'plpgsql' AND p.prokind = 'f' AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict
            AND NOT p.prosecdef AND NOT p.proleakproof AND p.procost = 100 AND p.prorows = 0
            AND p.pronargs = 0 AND p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype
            AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.jewelry_products'::pg_catalog.regclass)) AS attributes,
           p.proconfig AS config
      INTO actual
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
     WHERE p.oid = pg_catalog.to_regprocedure(guard.fn);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'R29-S3b pricing chain: % is not the approved definition ${when} (the function is missing); nothing was changed', guard.fn;
    END IF;
    IF actual.body IS DISTINCT FROM guard.body OR actual.attributes IS NOT TRUE OR (${config}) IS NOT TRUE THEN
      RAISE EXCEPTION 'R29-S3b pricing chain: % is not the approved definition ${when} (body sha256 %, attributes %, settings %); nothing was changed',
        guard.fn, coalesce(actual.body, 'none'), coalesce(actual.attributes::text, 'unreadable'), coalesce(actual.config::text, 'none');
    END IF;
  END LOOP;`
}

const CONFIG_NONE_OR_PINNED = `actual.config IS NULL OR actual.config = ${PINNED}`
const CONFIG_PINNED = `actual.config IS NOT DISTINCT FROM ${PINNED}`
/**
 * `into` := whether the V3 install ledger has a row matching `condition` (false without a ledger). Two statements: a
 * single expression would be planned against a ledger that may not exist (a migrated database without the V3 profile).
 */
const ledgerHas = (condition: string, into: string, pad: string) => `${pad}${into} := false;
${pad}IF pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL THEN
${pad}  SELECT EXISTS (SELECT 1 FROM public.djs_v3_install_ledger l WHERE ${condition}) INTO ${into};
${pad}END IF;`
/** Where the V3 ledger records profile file 15, it pinned these guards' search_path (15-search-path-hardening.sql). */
const FILE_15 = "l.position = 15 AND l.file = '15-search-path-hardening.sql'"

function checkBlock(tag: string, body: string, declare = ''): string {
  return `DO $${tag}$
DECLARE
  guard record;
  actual record;${declare}
BEGIN
  ${body}
END
$${tag}$;`
}

const before = (fn: GuardName) => ({ fn, body: APPROVED_BEFORE[fn] })
const after = (fn: GuardName) => (fn === 'djs_calc_approval_selling_calculated' ? before(fn) : { fn, body: sha256(NEW_BODIES[fn]) })

// ---------------------------------------------------------------------------------------------------------------------
// The schema changes.

const DRAFT_LIKE_COLUMNS = `ADD COLUMN pricing_engine varchar, ADD COLUMN gold_mode varchar,
    ADD COLUMN quote_currency public.enum_store_currency_currency, ADD COLUMN quote_amount_per_gram varchar,
    ADD COLUMN profile_id integer, ADD COLUMN profile_kind public.enum_exchange_rate_profiles_kind, ADD COLUMN profile_label text,
    ADD COLUMN rate_entry_id integer, ADD COLUMN rate_entry_revision integer,
    ADD COLUMN rate_base public.enum_store_currency_currency, ADD COLUMN rate_quote public.enum_store_currency_currency, ADD COLUMN rate varchar,
    ADD COLUMN store_rules_id integer, ADD COLUMN store_rules_revision integer, ADD COLUMN store_rules_increment integer`

/** By value bindings whose rows are never deleted (their guards); the foreign keys make that explicit. */
const bindingKeys = (table: string) => `ALTER TABLE public.${table}
    ADD CONSTRAINT ${table}_profile_id_exchange_rate_profiles_id_fk FOREIGN KEY (profile_id) REFERENCES public.exchange_rate_profiles (id) ON DELETE RESTRICT,
    ADD CONSTRAINT ${table}_rate_entry_id_exchange_rates_id_fk FOREIGN KEY (rate_entry_id) REFERENCES public.exchange_rates (id) ON DELETE RESTRICT,
    ADD CONSTRAINT ${table}_store_rules_id_store_pricing_rule_revisions_id_fk FOREIGN KEY (store_rules_id) REFERENCES public.store_pricing_rule_revisions (id) ON DELETE RESTRICT;`

const gatedOldChecks = (Object.keys(V1_GATE) as Array<keyof typeof V1_GATE>).map((name) => `ALTER TABLE ${CHECK_TABLE[name]} DROP CONSTRAINT ${name};
  ALTER TABLE ${CHECK_TABLE[name]} ADD CONSTRAINT ${name} CHECK (CASE WHEN ${V1_GATE[name]} THEN (${OLD_CHECKS[name]}) ELSE true END);`).join('\n  ')

const newChecks = Object.entries(R29_CHECKS).map(([name, c]) => `ALTER TABLE ${c.table} ADD CONSTRAINT ${name} CHECK (${c.expression});`).join('\n  ')

export const UP_SQL = `${checkBlock('before', definitionCheck(GUARDS.map((g) => before(g.fn)), CONFIG_NONE_OR_PINNED, 'before this migration'))}

  -- 1. Gold quotes (C2): a stated currency and amount, one USD form, one active quote per (karat, currency).
  ALTER TABLE public.gold_quotes ADD COLUMN currency public.enum_store_currency_currency, ADD COLUMN amount_per_gram varchar;
  ALTER TABLE public.gold_quotes ALTER COLUMN usd_per_gram DROP NOT NULL;
  ALTER TABLE public.gold_quotes DROP CONSTRAINT gold_quotes_usd_per_gram_check;
  ALTER TABLE public.gold_quotes ADD CONSTRAINT gold_quotes_usd_per_gram_check CHECK (usd_per_gram IS NULL OR ${OLD_CHECKS.gold_quotes_usd_per_gram_check});
  -- The new indexes exist before the old ones go (no window); existing rows satisfied the stricter old ones.
  CREATE UNIQUE INDEX gold_quotes_one_active_per_karat_currency ON public.gold_quotes (karat, currency) NULLS NOT DISTINCT WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX gold_quotes_karat_currency_revision ON public.gold_quotes (karat, currency, revision) NULLS NOT DISTINCT;
  DROP INDEX public.gold_quotes_one_active_per_karat;
  DROP INDEX public.gold_quotes_karat_revision;

  -- 2. The binding columns (SP-MG-2), nullable: NULL is engine v1, direct, USD. No row is written.
  ALTER TABLE public.calculated_price_drafts ${DRAFT_LIKE_COLUMNS};
  ALTER TABLE public.calculated_price_approvals ${DRAFT_LIKE_COLUMNS};
  ALTER TABLE public.calculated_price_basis_acknowledgements ADD COLUMN quote_currency public.enum_store_currency_currency, ADD COLUMN quote_amount_per_gram varchar;
  ALTER TABLE public.calculated_price_activations ADD COLUMN pricing_engine varchar;
  ALTER TABLE public.calculated_price_drafts ALTER COLUMN quote_usd_per_gram DROP NOT NULL;
  ALTER TABLE public.calculated_price_approvals ALTER COLUMN quote_usd_per_gram DROP NOT NULL;
  ALTER TABLE public.calculated_price_basis_acknowledgements ALTER COLUMN quote_usd_per_gram DROP NOT NULL;
  ${bindingKeys('calculated_price_drafts')}
  ${bindingKeys('calculated_price_approvals')}

  -- 3. The CHECKs: the old ones for v1 rows, exactly; the new ones for every row.
  ${gatedOldChecks}
  ${newChecks}

  -- 4. The guards, generalized (SP-MG-3), invoker, with the pinned search_path.
  ${(Object.keys(NEW_BODIES) as Array<keyof typeof NEW_BODIES>).map((fn) => guardDefinition(fn, NEW_BODIES[fn], true)).join('\n  ')}

${checkBlock('after', definitionCheck(GUARDS.map((g) => after(g.fn)), `CASE WHEN guard.fn = 'public.djs_calc_approval_selling_calculated()' THEN ${CONFIG_NONE_OR_PINNED} ELSE ${CONFIG_PINNED} END`, 'after this migration'))}`

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql.raw(UP_SQL))
}

/** The tables whose rows `down` must find free of engine v2 (locked first, as the store-currency migration does). */
const DOWN_LOCKED = 'public.gold_quotes, public.calculated_price_drafts, public.calculated_price_basis_acknowledgements, public.calculated_price_approvals, public.calculated_price_activations'

export async function downSql(): Promise<string> {
  const old = await approvedBodies()
  for (const g of GUARDS) {
    if (sha256(old[g.fn]) !== APPROVED_BEFORE[g.fn]) throw new Error(`R29-S3b pricing chain: the rebuilt approved body of ${g.fn} is not the approved one; nothing was sent`)
  }
  const dropColumns = (table: string, columns: readonly string[]) => `ALTER TABLE public.${table} ${columns.map((c) => `DROP COLUMN ${c}`).join(', ')};`
  return `LOCK TABLE ${DOWN_LOCKED} IN ACCESS EXCLUSIVE MODE;
  DO $refuse$
  DECLARE
    file19 boolean;
  BEGIN
${ledgerHas('l.position >= 19', 'file19', '    ')}
    IF pg_catalog.to_regprocedure('${R29_HOLD_SIGNATURE}') IS NOT NULL OR file19 THEN
      RAISE EXCEPTION 'R29-S3b rollback refused: profile file 19 (or its V2 counterpart) is installed, and its definers read the new columns';
    END IF;
    IF EXISTS (SELECT 1 FROM public.gold_quotes WHERE currency IS NOT NULL OR amount_per_gram IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.calculated_price_drafts WHERE pricing_engine IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.calculated_price_basis_acknowledgements WHERE quote_currency IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.calculated_price_approvals WHERE pricing_engine IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.calculated_price_activations WHERE pricing_engine IS NOT NULL) THEN
      RAISE EXCEPTION 'R29-S3b rollback refused: engine v2 rows or stated-currency gold quotes exist';
    END IF;
  END $refuse$;
${checkBlock('before', definitionCheck(GUARDS.map((g) => after(g.fn)), `CASE WHEN guard.fn = 'public.djs_calc_approval_selling_calculated()' THEN ${CONFIG_NONE_OR_PINNED} ELSE ${CONFIG_PINNED} END`, 'before this rollback'))}

  -- The approved guards, exactly; file 15's search_path again where the V3 ledger records it.
  ${(Object.keys(NEW_BODIES) as Array<keyof typeof NEW_BODIES>).map((fn) => guardDefinition(fn, old[fn], false)).join('\n  ')}
  DO $pin$
  DECLARE
    file15 boolean;
  BEGIN
${ledgerHas(FILE_15, 'file15', '    ')}
    IF file15 THEN
      ${(Object.keys(NEW_BODIES) as Array<keyof typeof NEW_BODIES>).map((fn) => `ALTER FUNCTION public.${fn}() SET search_path = pg_catalog, pg_temp;`).join('\n      ')}
    END IF;
  END $pin$;

  -- The CHECKs as the V2-09 migrations left them.
  ${Object.entries(R29_CHECKS).map(([name, c]) => `ALTER TABLE ${c.table} DROP CONSTRAINT ${name};`).join('\n  ')}
  ${(Object.keys(OLD_CHECKS) as CheckName[]).map((name) => `ALTER TABLE ${CHECK_TABLE[name]} DROP CONSTRAINT ${name};
  ALTER TABLE ${CHECK_TABLE[name]} ADD CONSTRAINT ${name} CHECK (${OLD_CHECKS[name]});`).join('\n  ')}

  -- The columns (their foreign keys go with them) and the NOT NULLs.
  ${dropColumns('calculated_price_drafts', BINDING_COLUMNS)}
  ${dropColumns('calculated_price_approvals', BINDING_COLUMNS)}
  ${dropColumns('calculated_price_basis_acknowledgements', ['quote_currency', 'quote_amount_per_gram'])}
  ${dropColumns('calculated_price_activations', ['pricing_engine'])}
  ALTER TABLE public.calculated_price_drafts ALTER COLUMN quote_usd_per_gram SET NOT NULL;
  ALTER TABLE public.calculated_price_approvals ALTER COLUMN quote_usd_per_gram SET NOT NULL;
  ALTER TABLE public.calculated_price_basis_acknowledgements ALTER COLUMN quote_usd_per_gram SET NOT NULL;

  -- Gold quotes: the old indexes before the new ones go, then the columns.
  CREATE UNIQUE INDEX gold_quotes_one_active_per_karat ON public.gold_quotes (karat) WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX gold_quotes_karat_revision ON public.gold_quotes (karat, revision);
  DROP INDEX public.gold_quotes_one_active_per_karat_currency;
  DROP INDEX public.gold_quotes_karat_currency_revision;
  ${dropColumns('gold_quotes', ['currency', 'amount_per_gram'])}
  ALTER TABLE public.gold_quotes ALTER COLUMN usd_per_gram SET NOT NULL;

${checkBlock('after', definitionCheck(GUARDS.map((g) => before(g.fn)), `CASE WHEN guard.fn = 'public.djs_calc_approval_selling_calculated()' THEN ${CONFIG_NONE_OR_PINNED} WHEN pinned THEN ${CONFIG_PINNED} ELSE actual.config IS NULL END`, 'after this rollback').replace('FOR guard IN', `${ledgerHas(FILE_15, 'pinned', '')}\n  FOR guard IN`), '\n  pinned boolean;')}`
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql.raw(await downSql()))
}
