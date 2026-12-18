import { REGISTRY_CURRENCY_CODES, isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { parseRate } from '../../../domain/exchange-rate'
import type { Karat } from '../../../domain/gold-quote'
import { analyzeGoldQuoteHistoryV2, type GoldQuoteRecordV2 } from '../../../domain/gold-quote-v2'
import {
  incrementIn,
  rateSourcesOf,
  roundingViewOf,
  type ProfileInput,
  type RateInput,
  type StoreRulesInput,
} from '../reference/reference-view'

// The « Prix » page's first-use list.
//
// A numbered checklist computed on the server from what exists; nothing is stored and there is no endpoint:
//   1. a gold quote (required);
//   2. an exchange-rate source and its rate (required when a quote's currency differs from the selling currency);
//   3. rounding (optional).
// The records come from the existing readers through their `@/cms` wrappers (`readGoldQuoteHistoryV2`,
// `readPricingReferenceHistory`); they are taken by shape, so this module imports nothing of src/server. Pure and
// server-safe: no React, no database, no clock.
//
// Fail closed: a quote history whose chains are broken, rates of an unknown source or a chain without exactly one head
// (`rateSourcesOf`), store rules without a single active revision (`roundingViewOf`), a selling currency the registry
// does not know, a step that is not a positive whole number of minor units, or a counted rate not in its stored
// canonical form: null, and the page shows its error alert, never a guessed checklist.

/** One active quote, as the step shows it: its stored per-gram amount, formatted on screen by `formatAmountPerGram`. */
export interface FirstUseQuote {
  readonly currency: RegistryCurrency
  readonly amountPerGram: string
}

/** The active quotes of one karat, in registry order. */
export interface FirstUseKarat {
  readonly karat: Karat
  readonly quotes: readonly FirstUseQuote[]
}

export type QuoteStep =
  /** No active quote in any currency. */
  | { readonly state: 'missing' }
  /** The active quotes by karat; `codes`: the quotes are in more than one currency, so each names its code. */
  | { readonly state: 'done'; readonly karats: readonly FirstUseKarat[]; readonly codes: boolean }

/** An active rate of an active source, « 1 base = rate quote »: base is a quote's currency, quote the selling one. */
export interface FirstUseRate {
  /** The owner's label as stored: content, never translated. */
  readonly source: string
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  /** The stored canonical text: formatted on screen by `formatExchangeRate` only. */
  readonly rate: string
}

export type RateStep =
  /** No quote yet: a rate will be needed only if a quote is in another currency (« Rien n'est prêt »). */
  | { readonly state: 'not_yet' }
  /** Every active quote is in the selling currency (« Or saisi en DZD seulement »). */
  | { readonly state: 'not_needed' }
  /** A quote is in `currency`, and no active source holds an active « 1 currency = … selling ». */
  | { readonly state: 'missing'; readonly currency: RegistryCurrency }
  /** Every quote currency other than the selling one has at least one active source with its active rate. */
  | { readonly state: 'done'; readonly rates: readonly FirstUseRate[] }

export type RoundingStep =
  /** k = 1 for the selling currency: prices keep their cents. */
  | { readonly state: 'none' }
  /** The selling currency's step, k in minor units (more than 1). */
  | { readonly state: 'done'; readonly increment: number }

export type FirstUseStatus =
  /** No quote yet: « 0 sur 1 requis pour commencer ». */
  | { readonly kind: 'start'; readonly done: number; readonly required: number }
  /** « 1 sur 2 requis · l'arrondi est facultatif ». */
  | { readonly kind: 'progress'; readonly done: number; readonly required: number }
  /** Every required step is done, but not all three: « Prêt · l'arrondi est facultatif ». */
  | { readonly kind: 'ready' }

export type FirstUseView =
  /** Quote, rate source and rounding are all in place: the compact line (« Tout est prêt »). */
  | { readonly layout: 'compact'; readonly currency: RegistryCurrency }
  | {
    readonly layout: 'list'
    /** The selling currency. */
    readonly currency: RegistryCurrency
    readonly status: FirstUseStatus
    readonly quote: QuoteStep
    readonly rate: RateStep
    readonly rounding: RoundingStep
  }

export interface FirstUseInput {
  /** The store's selling currency (`readStoreCurrency`). */
  readonly currency: string
  /** Every gold quote, both forms (`readGoldQuoteHistoryV2`). */
  readonly quotes: readonly GoldQuoteRecordV2[]
  readonly profiles: readonly ProfileInput[]
  readonly rates: readonly RateInput[]
  readonly storeRules: readonly StoreRulesInput[]
}

function quoteStepOf(active: readonly GoldQuoteRecordV2[]): QuoteStep {
  if (active.length === 0) return Object.freeze({ state: 'missing' })
  // The chains come by karat, then in registry order: a Map keeps that order.
  const byKarat = new Map<Karat, FirstUseQuote[]>()
  for (const quote of active) {
    const entry: FirstUseQuote = Object.freeze({ currency: quote.currency, amountPerGram: quote.amountPerGram })
    const list = byKarat.get(quote.karat)
    if (list) list.push(entry)
    else byKarat.set(quote.karat, [entry])
  }
  const karats = [...byKarat].map(([karat, quotes]): FirstUseKarat => Object.freeze({ karat, quotes: Object.freeze(quotes) }))
  return Object.freeze({ state: 'done', karats: Object.freeze(karats), codes: new Set(active.map((quote) => quote.currency)).size > 1 })
}

/**
 * The checklist for the records the readers returned, or null when they cannot be trusted (see the header). The active
 * quotes are the chain heads of a consistent history, by karat then registry order (`analyzeGoldQuoteHistoryV2`); a
 * stale quote still counts (« Périmé » warns, never blocks). A deactivated source never counts, and no inverse or
 * cross rate is derived: only « 1 quote currency = … selling currency » does.
 */
export function firstUseOf(input: FirstUseInput): FirstUseView | null {
  const currency = input.currency
  if (!isRegistryCurrency(currency)) return null
  const history = analyzeGoldQuoteHistoryV2(input.quotes)
  if (!history.ok) return null
  const sources = rateSourcesOf(input.profiles, input.rates)
  if (!sources) return null
  const rounding = roundingViewOf(input.storeRules, currency)
  if (!rounding) return null
  const increment = incrementIn(rounding.current?.increments, currency)
  if (!Number.isSafeInteger(increment) || increment < 1) return null

  const active = history.history.chains.map((chain) => chain.active)
  const quote = quoteStepOf(active)

  const foreign = REGISTRY_CURRENCY_CODES.filter((code) => code !== currency && active.some((record) => record.currency === code))
  const activeSources = sources.filter((source) => source.deactivation === null)
  const ratesFor = (base: RegistryCurrency): FirstUseRate[] => activeSources.flatMap((source) => source.chains
    .filter((chain) => chain.base === base && chain.quote === currency)
    .map((chain) => Object.freeze({ source: source.label, base, quote: currency, rate: chain.head.rate })))
  // A counted rate is shown (`formatExchangeRate`): it must be the stored canonical form, or nothing is shown.
  const counted = foreign.flatMap(ratesFor)
  if (counted.some((entry) => { const parsed = parseRate(entry.rate); return !parsed.ok || parsed.canonical !== entry.rate })) return null
  let rate: RateStep
  if (active.length === 0) rate = Object.freeze({ state: 'not_yet' })
  else if (foreign.length === 0) rate = Object.freeze({ state: 'not_needed' })
  else {
    const missing = foreign.find((code) => ratesFor(code).length === 0)
    rate = missing !== undefined
      ? Object.freeze({ state: 'missing', currency: missing })
      : Object.freeze({ state: 'done', rates: Object.freeze(counted) })
  }

  const roundingStep: RoundingStep = increment > 1 ? Object.freeze({ state: 'done', increment }) : Object.freeze({ state: 'none' })

  if (quote.state === 'done' && rate.state === 'done' && roundingStep.state === 'done') return Object.freeze({ layout: 'compact', currency })

  const required = rate.state === 'missing' || rate.state === 'done' ? 2 : 1
  const done = (quote.state === 'done' ? 1 : 0) + (rate.state === 'done' ? 1 : 0)
  const status: FirstUseStatus = quote.state === 'missing'
    ? Object.freeze({ kind: 'start', done, required })
    : done < required ? Object.freeze({ kind: 'progress', done, required }) : Object.freeze({ kind: 'ready' })
  return Object.freeze({ layout: 'list', currency, status, quote, rate, rounding: roundingStep })
}
