// The currency registry.
//
// The one source of currency facts for multi-currency gold pricing. It holds immutable currency metadata only:
// the supported ISO 4217 codes, their minor-unit exponents, localization and formatting metadata, and the
// technical arithmetic rules. A shop's rounding increment is a business choice, not a currency property, and is
// deliberately absent (it belongs to the store pricing rules). Nothing here names a country or a market.
//
// Pure and frozen: no database, clock or network. Engine v1 and `currency.ts` keep their own lists, unchanged; the
// registry test keeps `currency.ts`'s codes and exponents equal to these.

/** The supported codes: the four existing store currencies. */
export const REGISTRY_CURRENCY_CODES = Object.freeze(['EUR', 'USD', 'AED', 'DZD'] as const)
export type RegistryCurrency = (typeof REGISTRY_CURRENCY_CODES)[number]

/** The only rounding mode: ties away from zero, every amount being positive. */
export const REGISTRY_ROUNDING_MODE = 'half-up'

/**
 * Representation limit for any minor-unit amount: 2^53 − 1, the largest integer `Money.amountMinor`
 * holds exactly. A technical limit, never a business cap.
 */
export const REGISTRY_MAX_MINOR_AMOUNT = 9_007_199_254_740_991n

export interface CurrencyNames {
  readonly fr: string
  readonly ar: string
  readonly en: string
}

/** How `formatMoney` shows the currency today, per locale (`money.ts`): a symbol in fr and en, the name in ar. */
export interface CurrencyDisplay {
  readonly fr: { readonly tag: 'fr-FR'; readonly currencyDisplay: 'symbol' }
  readonly en: { readonly tag: 'en-GB'; readonly currencyDisplay: 'symbol' }
  readonly ar: { readonly tag: 'ar-u-nu-latn'; readonly currencyDisplay: 'name' }
}

export interface CurrencyArithmetic {
  readonly rounding: typeof REGISTRY_ROUNDING_MODE
  /** Scale of an amount in this currency (fixed making, a charge, net, gross): the exponent `e`. */
  readonly amountScale: number
  /** Scale of an amount per net gram (a gold quote, per-gram making): `e + 2`. */
  readonly perGramScale: number
  readonly maxMinorAmount: bigint
}

export interface CurrencyEntry {
  readonly code: RegistryCurrency
  /** ISO 4217 minor-unit exponent `e`. */
  readonly exponent: number
  readonly names: CurrencyNames
  readonly display: CurrencyDisplay
  readonly arithmetic: CurrencyArithmetic
}

const DISPLAY: CurrencyDisplay = Object.freeze({
  fr: Object.freeze({ tag: 'fr-FR', currencyDisplay: 'symbol' } as const),
  en: Object.freeze({ tag: 'en-GB', currencyDisplay: 'symbol' } as const),
  ar: Object.freeze({ tag: 'ar-u-nu-latn', currencyDisplay: 'name' } as const),
})

function entry(code: RegistryCurrency, exponent: number, names: CurrencyNames): CurrencyEntry {
  return Object.freeze({
    code,
    exponent,
    names: Object.freeze({ ...names }),
    display: DISPLAY,
    arithmetic: Object.freeze({
      rounding: REGISTRY_ROUNDING_MODE,
      amountScale: exponent,
      perGramScale: exponent + 2,
      maxMinorAmount: REGISTRY_MAX_MINOR_AMOUNT,
    }),
  })
}

// French names as `StoreCurrencySettings.tsx` shows them; Arabic as `components/manager/i18n/ar/pricing.ts`
// translates them (provisional, shown « non relu » until a qualified Arabic reviewer checks them); English names as
// listed here.
const ENTRIES: Readonly<Record<RegistryCurrency, CurrencyEntry>> = Object.freeze({
  EUR: entry('EUR', 2, { fr: 'Euro', ar: 'يورو', en: 'Euro' }),
  USD: entry('USD', 2, { fr: 'Dollar américain', ar: 'دولار أمريكي', en: 'US dollar' }),
  AED: entry('AED', 2, { fr: 'Dirham des Émirats arabes unis', ar: 'درهم إماراتي', en: 'UAE dirham' }),
  DZD: entry('DZD', 2, { fr: 'Dinar algérien', ar: 'دينار جزائري', en: 'Algerian dinar' }),
})

export function isRegistryCurrency(value: unknown): value is RegistryCurrency {
  return typeof value === 'string' && (REGISTRY_CURRENCY_CODES as readonly string[]).includes(value)
}

/** The entry of a supported code. Throws for anything else: callers check `isRegistryCurrency` on input first. */
export function currencyEntry(code: RegistryCurrency): CurrencyEntry {
  if (!isRegistryCurrency(code)) throw new RangeError('Not a registry currency')
  return ENTRIES[code]
}

/** Every entry, in the order of `REGISTRY_CURRENCY_CODES`. */
export function registryEntries(): readonly CurrencyEntry[] {
  return Object.freeze(REGISTRY_CURRENCY_CODES.map((code) => ENTRIES[code]))
}
