// The impact read's wire contract: what the reference dialogs ask (`GET /manager/api/pricing/impact`) and what they get
// back. Pure and shared: the route parses the query with it, the browser builds the query and reads the answer with it,
// and the server's core (src/server/modules/pricing-reference/impact.ts) returns its item shape. No database, clock or
// network here.
//
// A proposed change, before it is saved:
// - `quote`: a new gold quote for (karat, currency)                 `change=quote&karat=18&currency=EUR`
// - `rate`: a new rate base → quote for a rate source               `change=rate&profile=<id>&base=EUR&quote=DZD`
// - `deactivation`: a rate source deactivated                       `change=deactivation&profile=<id>`
// - `rounding`: a new step k (minor units) for one selling currency `change=rounding&currency=DZD&increment=<k>`
// plus an optional `lang=en|fr|ar`, the interface language, for the product names (French names in English, as the
// product content exists in French and Arabic only). Every value must be in its canonical form; a key repeated, a key
// the change does not take, or a value out of its domain makes the whole query invalid (never normalized or guessed).
//
// The answer lists the approvals not yet active that the change would make stale (never a price on sale): the product
// name as entered, the approval number, the approved price in minor units and its currency. At most IMPACT_LIMIT items,
// sorted by product name then approval number, and `total`, the full count. It is a snapshot: the write stays the only
// judge, and a failed or slow read never blocks it.

import { isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { checkRatePair } from '../../../domain/exchange-rate'
import { isKarat, type Karat } from '../../../domain/gold-quote'
import { maxIncrementFor } from '../../../domain/pricing-bounds-v2'
import { MANAGER_LANGUAGES, type ManagerLanguage } from '../language'

export type ImpactChange =
  | { readonly kind: 'quote'; readonly karat: Karat; readonly currency: RegistryCurrency }
  | { readonly kind: 'rate'; readonly profileId: number; readonly base: RegistryCurrency; readonly quote: RegistryCurrency }
  | { readonly kind: 'deactivation'; readonly profileId: number }
  | { readonly kind: 'rounding'; readonly currency: RegistryCurrency; readonly increment: number }

export type ImpactChangeKind = ImpactChange['kind']

/** One approval the change would make stale. `amountMinor` is the approved gross price, in minor units of `currency`. */
export interface ImpactItem {
  readonly productId: number
  /** The product's name as entered (the requested language's, else the French): store content, never translated. */
  readonly name: string
  readonly approvalId: number
  readonly amountMinor: number
  readonly currency: RegistryCurrency
}

export interface ImpactResult {
  /** Every affected approval, of which `items` holds the first IMPACT_LIMIT. */
  readonly total: number
  readonly items: readonly ImpactItem[]
}

export type ImpactAnswer = { readonly status: 'ok' } & ImpactResult

export const IMPACT_PATH = '/manager/api/pricing/impact'

/** The most items one answer carries; `total` still counts them all. */
export const IMPACT_LIMIT = 200

const MAX_INT4 = 2_147_483_647
const ID_TEXT = /^[1-9][0-9]{0,9}$/
const INCREMENT_TEXT = /^[1-9][0-9]{0,15}$/

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_INT4
}

function idOf(text: string): number | null {
  if (!ID_TEXT.test(text)) return null
  const value = Number(text)
  return isId(value) ? value : null
}

/**
 * The store rounding step's bounds, as `isStoreIncrement` states them (src/server/modules/pricing-reference/store-rules.ts):
 * 1 to 10^(e + 4) minor units.
 */
export function isImpactIncrement(currency: RegistryCurrency, value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && BigInt(value) <= maxIncrementFor(currency)
}

/** True for a change whose every value is in its domain (the browser checks before asking; the route parses again). */
export function isImpactChange(value: ImpactChange): boolean {
  switch (value.kind) {
    case 'quote': return isKarat(value.karat) && isRegistryCurrency(value.currency)
    case 'rate': return isId(value.profileId) && checkRatePair(value.base, value.quote).ok
    case 'deactivation': return isId(value.profileId)
    case 'rounding': return isRegistryCurrency(value.currency) && isImpactIncrement(value.currency, value.increment)
    default: return false
  }
}

/** The query string of a change, keys in a fixed order (no leading « ? »). */
export function impactQueryOf(change: ImpactChange, language: ManagerLanguage): string {
  const params = new URLSearchParams({ change: change.kind })
  switch (change.kind) {
    case 'quote': params.set('karat', String(change.karat)); params.set('currency', change.currency); break
    case 'rate': params.set('profile', String(change.profileId)); params.set('base', change.base); params.set('quote', change.quote); break
    case 'deactivation': params.set('profile', String(change.profileId)); break
    case 'rounding': params.set('currency', change.currency); params.set('increment', String(change.increment)); break
  }
  params.set('lang', language)
  return params.toString()
}

const KEYS: Readonly<Record<ImpactChangeKind, readonly string[]>> = {
  quote: ['change', 'karat', 'currency'],
  rate: ['change', 'profile', 'base', 'quote'],
  deactivation: ['change', 'profile'],
  rounding: ['change', 'currency', 'increment'],
}

const isKind = (value: string): value is ImpactChangeKind => Object.prototype.hasOwnProperty.call(KEYS, value)

/** The strict reading of the route's query: the change and the names' language, or null for anything else. */
export function parseImpactQuery(params: URLSearchParams): { readonly change: ImpactChange; readonly language: ManagerLanguage } | null {
  const keys = [...params.keys()]
  if (new Set(keys).size !== keys.length) return null
  const kind = params.get('change')
  if (kind === null || !isKind(kind)) return null
  const lang = params.get('lang')
  const wanted = lang === null ? KEYS[kind] : [...KEYS[kind], 'lang']
  if (keys.length !== wanted.length || !wanted.every((key) => params.has(key))) return null
  if (lang !== null && !(MANAGER_LANGUAGES as readonly string[]).includes(lang)) return null
  const language: ManagerLanguage = lang === null ? 'fr' : lang as ManagerLanguage
  const text = (key: string) => params.get(key) ?? ''
  let change: ImpactChange | null = null
  switch (kind) {
    case 'quote': {
      const karat = /^(18|21|22|24)$/.test(text('karat')) ? Number(text('karat')) : null
      const currency = text('currency')
      if (karat !== null && isKarat(karat) && isRegistryCurrency(currency)) change = { kind, karat, currency }
      break
    }
    case 'rate': {
      const profileId = idOf(text('profile'))
      const pair = checkRatePair(text('base'), text('quote'))
      if (profileId !== null && pair.ok) change = { kind, profileId, base: pair.pair.base, quote: pair.pair.quote }
      break
    }
    case 'deactivation': {
      const profileId = idOf(text('profile'))
      if (profileId !== null) change = { kind, profileId }
      break
    }
    case 'rounding': {
      const currency = text('currency')
      const increment = INCREMENT_TEXT.test(text('increment')) ? Number(text('increment')) : null
      if (isRegistryCurrency(currency) && isImpactIncrement(currency, increment)) change = { kind, currency, increment }
      break
    }
  }
  return change === null ? null : { change, language }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function readItem(value: unknown): ImpactItem | null {
  if (!isPlainObject(value)) return null
  const { productId, name, approvalId, amountMinor, currency } = value
  if (!isId(productId) || !isId(approvalId) || typeof name !== 'string' || name.trim() === '' || name.length > 1000
    || typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor < 0 || !isRegistryCurrency(currency)) return null
  return { productId, name, approvalId, amountMinor, currency }
}

/** The browser's strict reading of a 200 answer: null for anything that is not exactly an `ok` answer. */
export function readImpactAnswer(value: unknown): ImpactAnswer | null {
  if (!isPlainObject(value) || value.status !== 'ok' || !Array.isArray(value.items)) return null
  const { total } = value
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || value.items.length > IMPACT_LIMIT || total < value.items.length) return null
  if (total > value.items.length && value.items.length < IMPACT_LIMIT) return null
  const items: ImpactItem[] = []
  for (const each of value.items) {
    const item = readItem(each)
    if (!item) return null
    items.push(item)
  }
  return { status: 'ok', total, items }
}
