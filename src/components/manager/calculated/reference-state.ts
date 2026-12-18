// The pricing reference of the calculated-price page, composed on the server from the records the
// existing readers return (no new SQL, no grant): the gold quotes of every currency (`readGoldQuoteHistoryV2`), the rate
// sources (`readRateProfilesNative`), the rate entries (`readExchangeRatesNative`) and the current store rules
// (`readCurrentStoreRulesNative`).
//
// Two views of the same records:
// - `referenceStateOf`: the state the any-engine evaluator judges (readiness-v2.ts `ReferenceStateV2`), exactly as the
//   server builds it from its own rows (state-v2.ts quoteStateFromRow, profileStateFromRow, rateStateFromRow): a
//   superseded quote or entry, a deactivated source. The page and the server therefore list the same stale reasons;
// - `pricingChoicesOf`: what the editor may offer for a new draft: active quotes, active sources and their active
//   entries, and the store's step for the selling currency.
// Pure: no database, clock or network.

import { isRegistryCurrency, REGISTRY_CURRENCY_CODES, type RegistryCurrency } from '@/domain/currency-registry'
import type { GoldQuoteRecord } from '@/domain/gold-quote'
import { legacyGoldQuoteRecord, type GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import { currentIncrement, type ReferenceStateV2 } from '@/server/modules/calculated-prices/readiness-v2'
import type { ExchangeRateRecord } from '@/server/modules/pricing-reference/exchange-rates'
import type { RateProfileRecord } from '@/server/modules/pricing-reference/profiles'
import type { StoreRulesRevisionRecord } from '@/server/modules/pricing-reference/store-rules'
import type { PricingChoices, ProfileOption } from './pricing-basis'

export interface PricingReferenceRecords {
  readonly storeCurrency: string | null
  readonly quotes: readonly GoldQuoteRecordV2[]
  readonly profiles: readonly RateProfileRecord[]
  readonly rates: readonly ExchangeRateRecord[]
  readonly storeRules: StoreRulesRevisionRecord | null
}

export function referenceStateOf(records: PricingReferenceRecords): ReferenceStateV2 {
  return {
    storeCurrency: records.storeCurrency,
    storeRules: records.storeRules ? { id: records.storeRules.id, revision: records.storeRules.revision, increments: records.storeRules.increments } : null,
    quotes: records.quotes.map((quote) => ({ id: quote.id, karat: quote.karat, currency: quote.currency, revision: quote.revision, amountPerGram: quote.amountPerGram, superseded: quote.supersededAt !== null })),
    profiles: records.profiles.map((profile) => ({ id: profile.id, kind: profile.kind, label: profile.label, deactivated: profile.deactivation !== null })),
    rates: records.rates.map((rate) => ({ id: rate.id, profileId: rate.profileId, base: rate.base, quote: rate.quote, rate: rate.rate, revision: rate.revision, superseded: rate.supersededAt !== null })),
  }
}

/** Engine v1's quote history (USD rows only): a stated quote is never shown, bound or compared as USD. */
export function legacyQuotesOf(quotes: readonly GoldQuoteRecordV2[]): GoldQuoteRecord[] {
  return quotes.map(legacyGoldQuoteRecord).filter((quote): quote is GoldQuoteRecord => quote !== null)
}

const registryOrder = (currency: RegistryCurrency) => REGISTRY_CURRENCY_CODES.indexOf(currency)

/** The editor's offer: active quotes (by karat, then registry order), active sources and their active entries. */
export function pricingChoicesOf(records: PricingReferenceRecords): PricingChoices {
  const sellingCurrency = isRegistryCurrency(records.storeCurrency) ? records.storeCurrency : null
  const profile = (record: RateProfileRecord): ProfileOption => ({ id: record.id, kind: record.kind, label: record.label })
  const active = records.profiles.filter((record) => record.deactivation === null)
  const activeIds = new Set(active.map((record) => record.id))
  return {
    sellingCurrency,
    quotes: records.quotes.filter((quote) => quote.supersededAt === null)
      .sort((a, b) => a.karat - b.karat || registryOrder(a.currency) - registryOrder(b.currency))
      .map((quote) => ({ id: quote.id, karat: quote.karat, currency: quote.currency, revision: quote.revision, amountPerGram: quote.amountPerGram, createdAt: quote.createdAt })),
    profiles: active.map(profile),
    rates: records.rates.filter((rate) => rate.supersededAt === null && activeIds.has(rate.profileId))
      .map((rate) => ({ id: rate.id, profileId: rate.profileId, base: rate.base, quote: rate.quote, rate: rate.rate, revision: rate.revision, createdAt: rate.createdAt, createdBy: rate.createdBy.label })),
    increment: sellingCurrency === null ? 1 : currentIncrement(referenceStateOf(records).storeRules, sellingCurrency),
    deactivatedProfiles: records.profiles.filter((record) => record.deactivation !== null).map(profile),
  }
}
