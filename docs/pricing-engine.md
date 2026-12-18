# Pricing engine

A calculated price is computed by engine v2 (current), a pure TypeScript function
([`calculatePriceV2` in `src/domain/calculated-pricing-v2.ts`](../src/domain/calculated-pricing-v2.ts)) that works
in exact rational arithmetic on `bigint` and rounds once, half up, at the end. The browser runs it to preview a draft,
and the server runs it again on the rows it has locked; the two results must match, or the draft is refused. The
database does not compute prices. It stores the result with every input it depends on (the gold quote, the exchange
rate, the rate source and the store's rounding increment), checks the stored amounts for consistency, and refuses
approvals and activations whose bindings are no longer current. A price reaches the catalogue only after an approval
and an activation, each confirmed by a fresh re-authentication. Engine v1 (retired) is still readable in the schema
but is refused by the application.

## Inputs

`PricingInputV2` fields, with their bounds ([`src/domain/pricing-bounds-v2.ts`](../src/domain/pricing-bounds-v2.ts),
[`src/domain/currency-registry.ts`](../src/domain/currency-registry.ts)):

| Field | Meaning | Form and bounds |
|---|---|---|
| `sellingCurrency` | the store currency | `EUR`, `USD`, `AED` or `DZD`; all have 2 decimal places (exponent `e = 2`) |
| `karat` | gold purity | 18, 21, 22 or 24 |
| `netWeightGrams` | net gold weight | up to 3 decimals, in (0, 1000.000] |
| `gold` | `{ mode: 'direct', quote }` or `{ mode: 'converted', quote, rate }` | `quote = { karat, currency, amountPerGram }`, up to `e + 2` decimals; `rate = { base, quote, rate }`, up to 10 decimals, in (0, 10^9] |
| `making` | making charge | `{ kind: 'fixed', amount }` up to `e` decimals, or `{ kind: 'per_gram', amountPerGram }` up to `e + 2` decimals |
| `charges` | itemized costs | each `{ category, identity, amount }`; categories `gemstone`, `setting`, `finishing`, `certification`, `packaging`, `third_party_production`; identity is an invoice line or a service id; duplicates refused |
| `method` | pricing method | `{ kind: 'cost_plus', markupPercent }` in [0, 500.00], or `{ kind: 'gold_multiplier', multiplier }` in [0.01, 10.00] |
| `tax` | tax handling | `{ mode: 'exclusive' \| 'inclusive', ratePercent }` in [0, 100.0000] |
| `increment` | rounding increment `k` in minor units | integer from 1 to 10^(e+4), default 1 |

Direct mode needs a quote in the selling currency and no rate. Converted mode needs a quote in another currency and a
rate whose base is the quote's currency and whose quote is the selling currency: no inverse and no cross rate. Amount
maxima per currency are the USD maxima multiplied by a fixed factor (`BUSINESS_HEADROOM`: EUR 1, USD 1, AED 10,
DZD 1000). These maxima only catch typing errors; they never enter a price.

## Arithmetic

All values are exact fractions of `bigint`s ([`src/domain/exact-rational.ts`](../src/domain/exact-rational.ts)).
Nothing is rounded before the final step.

| Symbol | Definition |
|---|---|
| `W` | net weight |
| `G_ref` | `W × quote.amountPerGram`, in the quote's currency |
| `G` | `G_ref` in direct mode; `G_ref × rate` in converted mode (only gold is converted) |
| `M` | the fixed making amount, or `W × amountPerGram` |
| `C` | the sum of the charges |
| `B` | `G + M + C`, the valuation basis (a reference value, not a verified acquisition cost) |
| `P` | cost plus: `B × (1 + markup / 100)`; gold multiplier: `G × multiplier + M + C` |
| `T` | `1 + taxRate / 100` |
| exact net, exact gross | exclusive: `net = P`, `gross = P × T`; inclusive: `gross = P`, `net = P / T` |

Rounding is half up: `R(n / d)` at `s` decimals is `floor((2·n·10^s + d) / (2·d))` (`roundHalfUpToScale`).

- **`k = 1`**: net and gross are each rounded to `e` decimals.
- **`k > 1`**: the gross is rounded to a whole multiple of `k` minor units,
  `grossMinor = R(gross × 10^e / k) × k`. The net is then extracted from the rounded gross,
  `netMinor = R(grossMinor / 10^e / T)` at `e` decimals.
- In both cases `taxMinor = grossMinor − netMinor`. Tax is never rounded on its own.

The result is refused with `unrepresentable_amount` above 2^53 − 1 minor units, and with `below_minimum_price` when the
net or the gross is below one minor unit. `belowValuationBasis` is true when the exact net is below `B`, or, when
`k > 1`, when the rounded net is below `B`. `incrementAdjustment` is the rounded gross minus the exact gross. The engine
does not resolve a legal tax rule: the tax rate is an input, and `legalTaxRule` is always `'unsupported'`.

## Where the computation runs, and how TypeScript and SQL agree

The arithmetic exists only in TypeScript.

1. **Browser.** The draft editor runs `calculatePriceV2` and sends its preview (net, tax, gross, below-basis flag)
   with the inputs.
2. **Server, on save.** The draft service locks the product, the store currency, the active store-rules revision,
   the quote and, in converted mode, the rate source and the rate entry (`djs_r29_pricing_hold`). It re-reads them,
   runs the engine on the locked values, and refuses the save with `preview_mismatch` if any of the four preview
   values differ ([`src/cms/calculated-price-drafts.ts`](../src/cms/calculated-price-drafts.ts)). It stores the
   inputs, the canonical inputs, the evidence, the amounts, every binding by value, and a SHA-256 digest of the
   canonical JSON of the engine id, bindings, input, result and evidence
   ([`src/domain/calculated-price-draft-v2.ts`](../src/domain/calculated-price-draft-v2.ts)).
3. **Database.** CHECK constraints and guard triggers verify structure, not arithmetic: amounts are integers,
   `gross_minor = net_minor + tax_minor`, net and gross are at least 1, gross is at most 2^53 − 1, the digest has the
   expected form, and every binding matches the current quote, rate source, rate entry, store rules and store
   currency. An approval must copy the draft's amounts; an activation's amount must equal the approval's gross.
4. **Server, on approval and activation.** The evaluator re-runs the engine on the stored inputs and bindings and
   compares the result, the evidence and the digest (`server_reproduction` in
   [`src/server/modules/calculated-prices/readiness-v2.ts`](../src/server/modules/calculated-prices/readiness-v2.ts)).

Tests that show the agreement:

- [`src/domain/calculated-pricing-v2-oracle.test.ts`](../src/domain/calculated-pricing-v2-oracle.test.ts): 2,000
  seeded cases per registry currency against an independent integer oracle, plus 2,000 direct-USD cases with `k = 1`
  against engine v1;
- [`tests/integration/pricing-chain.test.ts`](../tests/integration/pricing-chain.test.ts): "the stored row reproduces
  its digest with the pure v2 engine; any binding changed gives another digest";
- [`src/domain/calculated-pricing-v2.test.ts`](../src/domain/calculated-pricing-v2.test.ts): vectors, ties, invariants,
  monotonicity and refusals.

## Worked examples

The inputs come from `src/domain/calculated-pricing-v2.test.ts`. The intermediate values were printed by running
`calculatePriceV2` with `npx tsx` from the repository root; they match the test assertions.

### 1. Direct USD, cost plus, exclusive tax, `k = 1`

Inputs: 18 k, `netWeightGrams '4.2'`, direct quote `76.5` USD per gram, fixed making `50`, one `setting` charge of
`30`, cost plus `20` %, exclusive tax `5.5` %. Test: "reproduces … in direct USD: 48156 / 2649 / 50805, not below
basis".

| Step | Value |
|---|---|
| `G = 4.2 × 76.5` | 321.3 |
| `B = 321.3 + 50 + 30` | 401.3 |
| `P = 401.3 × 1.20` | 481.56 |
| exact net `= P` | 481.56 |
| exact gross `= 481.56 × 1.055` | 508.0458 |
| `netMinor = R(481.56)` | 48156 (481.56) |
| `grossMinor = R(508.0458)` | 50805 (508.05) |
| `taxMinor = 50805 − 48156` | 2649 (26.49) |
| `incrementAdjustment = 508.05 − 508.0458` | 0.0042 |
| below basis: 481.56 < 401.3? | no |

With the same inputs and inclusive tax (computed, not asserted by a test): gross is 481.56, exact net is
481.56 / 1.055 = 456.4549…, so the result is net 45645, tax 2511, gross 48156.

### 2. Converted to DZD, increment `k = 10000` (100.00 DZD)

Inputs: selling currency DZD, 18 k, `netWeightGrams '2'`, quote `100` EUR per gram, rate EUR → DZD `150`, fixed making
`1000`, no charges, cost plus `20` %, exclusive tax `19` %, `increment 10000`. Test: "applies a shop increment to gross
only, and extracts the net from it".

| Step | Value |
|---|---|
| `G_ref = 2 × 100` | 200 EUR |
| `G = 200 × 150` | 30000 DZD |
| `B = 30000 + 1000 + 0` | 31000 |
| `P = 31000 × 1.20` | 37200 |
| exact gross `= 37200 × 1.19` | 44268 |
| `grossMinor = R(44268 × 100 / 10000) × 10000 = R(442.68) × 10000` | 4430000 (44300.00) |
| `netMinor = R(44300 / 1.19) = R(37226.8907…)` | 3722689 (37226.89) |
| `taxMinor = 4430000 − 3722689` | 707311 (7073.11) |
| `incrementAdjustment = 44300 − 44268` | 32 |
| below basis: 37200 < 31000, or 37226.89 < 31000? | no |

With `k = 1` the same inputs give net 3720000, tax 706800, gross 4426800 (test "converts the gold value only").

### 3. Below the basis only after rounding, `k = 100`

Inputs: direct USD, `netWeightGrams '1'`, quote `10.4`, making `0`, no charges, cost plus `0` %, exclusive tax `0` %,
`increment 100` (1.00 USD). Test: "also compares the final net when k > 1".

| Step | Value |
|---|---|
| `G = B = P` = exact net = exact gross | 10.4 |
| `grossMinor = R(10.4 × 100 / 100) × 100 = R(10.4) × 100` | 1000 (10.00) |
| `netMinor = R(10.00 / 1)` | 1000 (10.00) |
| `incrementAdjustment` | −0.4 |
| below basis: exact net 10.4 < 10.4? no; rounded net 10.00 < 10.4? | yes |

The flag is true, so this draft needs a below-basis acknowledgement before it can be approved.

## Staleness

Every draft, review, acknowledgement and approval is bound by value to the rows its calculation used. A binding stops
being current when:

| Reason | Condition |
|---|---|
| quote changed | the bound gold quote is no longer the active quote for its karat at the bound revision |
| `rate_changed` | the bound rate entry is no longer its rate source's active entry for the pair |
| `profile_changed` | the bound rate source is deactivated |
| `store_rounding_changed` | the store's current `k` for the selling currency differs from the bound one (a change to another currency's `k` does not count) |
| store currency | the store currency is no longer the draft's selling currency |
| stale draft | a newer draft revision exists |
| `engine_changed` | the record's engine is not accepted for new approvals (application verdict only) |

The checks run at every step: when a draft is saved, a review or acknowledgement recorded, an approval inserted, a
price activated, and a calculated price published. In the database the guard triggers call `djs_r29_pricing_hold`
first, then compare the bindings under those locks; a stale approval fails with a named constraint such as
`djs_calc_approval_rate_changed`. The activation definer maps its refusals to reasons such as
`activation-rate-changed`, `activation-profile-changed`, `activation-store-rounding-changed`,
`activation-quote-changed` and `activation-stale-draft`. The rate and store-rules writers refuse a change whose
expected chain head is no longer current (`DR004`), so a concurrent change is never resolved by last write wins.

An activated, published price does not change when a rate changes later. Publishing it again after it was hidden is
refused while its bindings are stale (`djs_calc_price_rate_changed`).

## Approval and activation

```mermaid
flowchart LR
  draft["Draft saved<br/>(engine v2, preview equals server result)"] --> review["Making-charge overlap review<br/>(scope and per-charge decision)"]
  review --> ack{"Below basis?"}
  ack -- yes --> acknowledge["Below-basis acknowledgement<br/>of this exact draft"]
  ack -- no --> approve
  acknowledge --> approve["Approval<br/>(re-authenticated session)"]
  approve --> activate["Activation<br/>(another re-authenticated session)"]
  activate --> sale["Price on the product;<br/>published separately"]
```

- The overlap review records how the making charge relates to each itemized charge (`distinct`,
  `included_in_making`, `partially_included`) and declares the making charge's scope. A review never changes a
  charge; an overlap needs a corrected draft revision. A scope of `unknown` blocks approval.
- Approval and activation each require a session signed in at most 5 minutes earlier, judged on the database clock.
  The dialog asks for the password and calls `POST /manager/api/auth/reauth`, which rotates the session. Each session
  can approve once and activate once, and the session that approved cannot activate. In practice the owner
  re-authenticates twice.
- Each approval and activation stores the version and SHA-256 digest of the French statement the owner confirmed.
- The activation runs as a product operation under the product hold and the advisory lock 207209, checks that the
  approval still holds on every binding, inserts the activation, and writes a new draft version of the product with
  the calculated price. Publishing it is a separate step. See
  [concurrency-and-idempotency.md](concurrency-and-idempotency.md).

## Engine v1 (retired)

Engine v1 priced in USD only ([`src/domain/calculated-pricing.ts`](../src/domain/calculated-pricing.ts)). Its exact
arithmetic, gold quotes and overlap reviews remain because engine v2 builds on them. Retirement is an application rule
([`src/domain/pricing-engine-acceptance.ts`](../src/domain/pricing-engine-acceptance.ts)):

- `PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS` contains only `R29_ENGINE_ID` (engine v2, whose identifier string is
  `'r29-multi-currency-pricing-v1'`). `RETIRED_PRICING_ENGINES` contains `CALCULATED_DRAFT_ENGINE` (engine v1).
- A stored row names its engine in `pricing_engine`; NULL means engine v1.
- The draft, acknowledgement and approval routes answer 400 to a valid engine v1 body before any statement.
- An otherwise valid engine v1 approval reads as `engine_changed` (stale), and an engine v1 current draft is not
  assessed (`unverifiable`), so no review, approval or activation is offered.

The database CHECKs still admit engine v1 rows. That direction is deliberate: the application may refuse what the
database admits, never the reverse. Tests: [`src/cms/retired-engine-v1.test.ts`](../src/cms/retired-engine-v1.test.ts)
(including a control that re-accepts engine v1 through a test seam and shows the verdict changes),
[`tests/integration/multi-currency-services.test.ts`](../tests/integration/multi-currency-services.test.ts) (the 400
answers), and `pricing-chain.test.ts`, which shows engine v1 rows still work at the database level.
