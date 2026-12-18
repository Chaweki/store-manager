import { isStoredProfileLabel, PROFILE_KINDS, type ProfileKind } from '../../../domain/calculated-price-draft-v2'
import { roundHalfUpToIncrement } from '../../../domain/calculated-pricing-v2'
import { currencyEntry, isRegistryCurrency, type RegistryCurrency } from '../../../domain/currency-registry'
import { divide, formatScaled, fromScaled, rational, roundHalfUpToScale } from '../../../domain/exact-rational'
import type { RateParseFailure } from '../../../domain/exchange-rate'
import { maxIncrementFor } from '../../../domain/pricing-bounds-v2'
import type { ManagerLanguage } from '../language'
import type { RoundingStepFailure, TypedDecimalFailure } from '../typed-decimal'
import type { ReferenceWriteStatus } from './reference-write'

// What the « Taux de change » and « Arrondi des prix » pages show, built on the server
// from the records the existing readers return (`readPricingReferenceHistory`, src/cms/pricing-reference-writes.ts;
// no new SQL, no grant), and the fixed texts of their forms. Pure and server-safe: no React, no database, no clock.
//
// The records are taken by shape, so this module imports nothing of src/server: a `RateProfileRecord`, an
// `ExchangeRateRecord` and a `StoreRulesRevisionRecord` fit the inputs below as they are.

/** An author as the readers give it: the account e-mail. */
interface AuthorInput { readonly label: string }

export interface ProfileInput {
  readonly id: number
  readonly kind: ProfileKind
  readonly label: string
  readonly createdAt: string
  readonly createdBy: AuthorInput
  readonly deactivation: { readonly at: string; readonly by: AuthorInput } | null
}

export interface RateInput {
  readonly id: number
  readonly profileId: number
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  readonly rate: string
  readonly revision: number
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: AuthorInput
}

export interface StoreRulesInput {
  readonly id: number
  readonly revision: number
  readonly increments: Readonly<Partial<Record<RegistryCurrency, number>>>
  readonly supersededAt: string | null
  readonly createdAt: string
  readonly createdBy: AuthorInput
}

// ---- « Taux de change » --------------------------------------------------------------------------------------------

/** A chain's active entry (« Taux n° {id} »). */
export interface RateEntryView {
  readonly id: number
  readonly revision: number
  /** The stored canonical text, 10 decimals: formatted on screen by `formatExchangeRate` only. */
  readonly rate: string
  readonly createdAt: string
  readonly createdBy: string
}

/** One (source, base, quote) chain: « 1 base = rate quote ». No inverse or cross rate is ever derived. */
export interface RateChainView {
  readonly base: RegistryCurrency
  readonly quote: RegistryCurrency
  readonly head: RateEntryView
}

export interface RateSourceView {
  readonly id: number
  readonly kind: ProfileKind
  /** The owner's label as stored: content, never translated. */
  readonly label: string
  readonly createdAt: string
  readonly createdBy: string
  readonly deactivation: { readonly at: string; readonly by: string } | null
  readonly chains: readonly RateChainView[]
}

/**
 * The sources with their chains: the active sources first, then the deactivated ones (read only, kept in the history),
 * each in id order; each source's chains in the order of their first entry. Null when the records disagree (a rate of
 * an unknown source, a chain with no head or two): the page then shows its error, never a guess.
 */
export function rateSourcesOf(profiles: readonly ProfileInput[], rates: readonly RateInput[]): RateSourceView[] | null {
  const known = new Set(profiles.map((profile) => profile.id))
  const chains = new Map<string, RateInput[]>()
  for (const rate of rates) {
    if (!known.has(rate.profileId)) return null
    const key = `${rate.profileId}:${rate.base}:${rate.quote}`
    const chain = chains.get(key)
    if (chain) chain.push(rate)
    else chains.set(key, [rate])
  }
  const byProfile = new Map<number, RateChainView[]>()
  for (const entries of chains.values()) {
    const heads = entries.filter((entry) => entry.supersededAt === null)
    if (heads.length !== 1) return null
    const head = heads[0]
    const list = byProfile.get(head.profileId) ?? []
    list.push(Object.freeze({
      base: head.base, quote: head.quote,
      head: Object.freeze({ id: head.id, revision: head.revision, rate: head.rate, createdAt: head.createdAt, createdBy: head.createdBy.label }),
    }))
    byProfile.set(head.profileId, list)
  }
  const sources = profiles.map((profile): RateSourceView => Object.freeze({
    id: profile.id, kind: profile.kind, label: profile.label, createdAt: profile.createdAt, createdBy: profile.createdBy.label,
    deactivation: profile.deactivation ? Object.freeze({ at: profile.deactivation.at, by: profile.deactivation.by.label }) : null,
    chains: Object.freeze(byProfile.get(profile.id) ?? []),
  }))
  const order = (a: RateSourceView, b: RateSourceView) => Number(a.deactivation !== null) - Number(b.deactivation !== null) || a.id - b.id
  return sources.sort(order)
}

/** The chain of `pair` in `source`, if it has one: a new rate for it continues that chain (its head is expected). */
export function chainOf(source: RateSourceView, base: RegistryCurrency, quote: RegistryCurrency): RateChainView | null {
  return source.chains.find((chain) => chain.base === base && chain.quote === quote) ?? null
}

/** The source kinds' names (descriptive only), as the add-source dialog offers them; none is preselected. */
export const PROFILE_KIND_CHOICES: Readonly<Record<ProfileKind, { readonly title: string; readonly description: string }>> = Object.freeze({
  official: { title: 'Officiel', description: 'Taux publié par une autorité, par exemple une banque centrale.' },
  supplier: { title: 'Fournisseur', description: 'Taux que vous applique un fournisseur ou un affineur.' },
  market: { title: 'Marché', description: 'Taux relevé sur un marché ou un site de cotation.' },
  custom: { title: 'Personnalisé', description: 'Taux que vous fixez vous-même.' },
})

/** The kind as the source card's badge reads it. */
export const PROFILE_KIND_BADGES: Readonly<Record<ProfileKind, string>> = Object.freeze({
  official: 'Type : officiel',
  supplier: 'Type : fournisseur',
  market: 'Type : marché',
  custom: 'Type : personnalisé',
})

/** The kind as a dialog's subtitle names the source (« Source officielle »). */
export const PROFILE_KIND_NAMES: Readonly<Record<ProfileKind, string>> = Object.freeze({
  official: 'Source officielle',
  supplier: 'Source fournisseur',
  market: 'Source de marché',
  custom: 'Source personnalisée',
})

export const PROFILE_KIND_ORDER: readonly ProfileKind[] = PROFILE_KINDS

export type LabelCheck = { readonly ok: true; readonly label: string } | { readonly ok: false; readonly message: string }

/** The form errors of a source name, checked in the page before anything is sent. */
export const LABEL_ERRORS = Object.freeze({
  empty: 'Saisissez un nom.',
  tooLong: 'Au plus 256 caractères.',
  character: 'Ce nom contient un caractère invisible ou de contrôle. Retirez-le.',
  taken: 'Une source active porte déjà ce nom (sans tenir compte des majuscules). Choisissez un autre nom.',
  kind: 'Choisissez un type de source.',
  password: 'Saisissez votre mot de passe.',
})

/** The name as stored (NFC, trimmed) is compared without case to the active sources' names. */
const sameName = (a: string, b: string) => a.toLocaleLowerCase('fr') === b.toLocaleLowerCase('fr')

/**
 * A typed source name in the stored form (`isStoredProfileLabel`, src/domain/calculated-price-draft-v2.ts: NFC,
 * trimmed, 1 to 256 UTF-16 code units, no control or format character), and free among the active sources whatever its
 * case. The route checks again; a name taken in the meantime comes back as a conflict.
 */
export function checkSourceLabel(typed: string, activeLabels: readonly string[]): LabelCheck {
  const label = typed.normalize('NFC').trim()
  if (!label) return { ok: false, message: LABEL_ERRORS.empty }
  if (label.length > 256) return { ok: false, message: LABEL_ERRORS.tooLong }
  if (!isStoredProfileLabel(label)) return { ok: false, message: LABEL_ERRORS.character }
  if (activeLabels.some((active) => sameName(active.normalize('NFC'), label))) return { ok: false, message: LABEL_ERRORS.taken }
  return { ok: true, label }
}

/** The rate field's errors before sending; the Arabic comma has the one shared typed-decimal message. */
export const RATE_ERRORS: Readonly<Record<RateParseFailure | TypedDecimalFailure, string>> = Object.freeze({
  empty: 'Saisissez le taux.',
  not_a_string: 'Saisissez le taux.',
  malformed: 'Taux non reconnu : chiffres et une virgule, sans espace, signe ni séparateur de milliers (ex. 152,25).',
  too_long: 'Taux non reconnu : chiffres et une virgule, sans espace, signe ni séparateur de milliers (ex. 152,25).',
  excess_scale: 'Dix décimales au maximum.',
  out_of_range: 'Saisissez un taux supérieur à 0 et d’au plus 1 000 000 000.',
  decimal_comma: 'Utilisez le point pour les décimales, par exemple 152.25',
})

/** The pair of a new rate (« Ajouter un taux »): two different currencies, checked before the review. */
export const PAIR_ERRORS = Object.freeze({
  base: 'Choisissez la monnaie de départ.',
  quote: 'Choisissez la monnaie d’arrivée.',
  same: 'Choisissez deux monnaies différentes : un taux relie une monnaie à une autre.',
})

// ---- « Arrondi des prix » ------------------------------------------------------------------------------------------

/** One revision of the store rules, as the history shows it for the selling currency. */
export interface RoundingRevisionView {
  readonly id: number
  readonly revision: number
  /** k for the selling currency, in minor units (1: no step). */
  readonly increment: number
  readonly createdAt: string
  readonly createdBy: string
  readonly current: boolean
}

export interface RoundingView {
  /** The selling currency: only its step decides which approvals become stale. */
  readonly currency: RegistryCurrency
  /** The active revision: its whole map is sent again with one change (a currency it omits has k = 1). */
  readonly current: {
    readonly id: number
    readonly revision: number
    readonly increments: Readonly<Partial<Record<RegistryCurrency, number>>>
    readonly createdAt: string
    readonly createdBy: string
  } | null
  /** Newest first. */
  readonly history: readonly RoundingRevisionView[]
}

/** k of `currency` in a map: the map's, or 1 when it names none (`storeIncrementFor`). */
export function incrementIn(increments: Readonly<Partial<Record<RegistryCurrency, number>>> | null | undefined, currency: RegistryCurrency): number {
  return increments?.[currency] ?? 1
}

/** The page's view of the store rules for `currency`, or null when the history has no single active revision. */
export function roundingViewOf(revisions: readonly StoreRulesInput[], currency: RegistryCurrency): RoundingView | null {
  if (!isRegistryCurrency(currency)) return null
  const active = revisions.filter((revision) => revision.supersededAt === null)
  if (active.length > 1 || (revisions.length > 0 && active.length === 0)) return null
  const head = active[0] ?? null
  return Object.freeze({
    currency,
    current: head ? Object.freeze({ id: head.id, revision: head.revision, increments: Object.freeze({ ...head.increments }), createdAt: head.createdAt, createdBy: head.createdBy.label }) : null,
    history: Object.freeze([...revisions].sort((a, b) => b.revision - a.revision).map((revision) => Object.freeze({
      id: revision.id, revision: revision.revision, increment: incrementIn(revision.increments, currency),
      createdAt: revision.createdAt, createdBy: revision.createdBy.label, current: revision.supersededAt === null,
    }))),
  })
}

/** The whole map a save sends: the active revision's, with `currency` set to `increment` (k = 1 is « no step »: omitted). */
export function incrementsWith(current: RoundingView['current'], currency: RegistryCurrency, increment: number): Partial<Record<RegistryCurrency, number>> {
  const next: Partial<Record<RegistryCurrency, number>> = { ...(current?.increments ?? {}) }
  if (increment === 1) delete next[currency]
  else next[currency] = increment
  return next
}

/** The quick picks (« 10, 100, 1 000 DZD »): 10, 100 and 1 000 units of the currency, in minor units. */
export function quickSteps(currency: RegistryCurrency): number[] {
  const unit = 10 ** currencyEntry(currency).exponent
  return [10 * unit, 100 * unit, 1000 * unit].filter((step) => BigInt(step) <= maxIncrementFor(currency))
}

/** The step the « par exemple » texts name (« au multiple de 100 DZD »): 100 units, in minor units. */
export function exampleStep(currency: RegistryCurrency): number {
  return 100 * 10 ** currencyEntry(currency).exponent
}

/**
 * The step as the field proposes it, without needless zeros (« 100 »): the point form in Arabic, the comma in French.
 * What the owner types afterwards stays as typed.
 */
export function typedStepOf(increment: number, currency: RegistryCurrency, language: ManagerLanguage): string {
  let text = formatScaled(BigInt(increment), currencyEntry(currency).exponent)
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '')
  return language === 'fr' ? text.replace('.', ',') : text
}

/** The worked example (« 44 268 DZD → 44 300 DZD »), the no-step example (« 44 268,47 DZD ») and the tax. */
export const ROUNDING_EXAMPLE_MINOR = 4_426_800
export const NO_STEP_EXAMPLE_MINOR = 4_426_847
/** A fictional rate, for the example only: never a store's tax, never a claim about any jurisdiction. The page says so:
 * 19 % is kept only as a clearly fictional tax example. */
export const EXAMPLE_TAX_PERCENT = 19

export interface RoundingExample {
  /** The exact gross price and the price after the step, in minor units. */
  readonly before: number
  readonly after: number
  /** A tie, when the step has an exact half: it goes up. */
  readonly halfway: { readonly before: number; readonly after: number } | null
  /** The price before tax recomputed from the rounded price, at EXAMPLE_TAX_PERCENT, half-up to the currency's scale. */
  readonly net: number
}

/** The example for step `increment` (minor units), with the engine's own rounding (`roundHalfUpToIncrement`). */
export function roundingExample(currency: RegistryCurrency, increment: number): RoundingExample {
  const exponent = currencyEntry(currency).exponent
  const k = BigInt(increment)
  const round = (minor: bigint) => roundHalfUpToIncrement(fromScaled(minor, exponent), exponent, k)
  const before = BigInt(ROUNDING_EXAMPLE_MINOR)
  const after = round(before)
  let halfway: RoundingExample['halfway'] = null
  if (k % 2n === 0n && k > 1n) {
    const tie = (before / k) * k + k / 2n
    halfway = { before: Number(tie), after: Number(round(tie)) }
  }
  const net = roundHalfUpToScale(divide(fromScaled(after, exponent), rational(100n + BigInt(EXAMPLE_TAX_PERCENT), 100n)), exponent)
  return { before: Number(before), after: Number(after), halfway, net: Number(net) }
}

/** The step field's errors before sending; the Arabic comma has the one shared typed-decimal message. */
export const STEP_ERRORS: Readonly<Record<RoundingStepFailure, string>> = Object.freeze({
  empty: 'Saisissez le palier.',
  not_a_string: 'Saisissez le palier.',
  malformed: 'Palier non reconnu : chiffres et une virgule, sans espace, signe ni séparateur de milliers (ex. 100 ou 0,05).',
  too_long: 'Palier non reconnu : chiffres et une virgule, sans espace, signe ni séparateur de milliers (ex. 100 ou 0,05).',
  excess_scale: 'Le palier doit être compris entre {0} et {1}, au centime près.',
  below_minimum: 'Le palier doit être compris entre {0} et {1}, au centime près.',
  above_maximum: 'Le palier doit être compris entre {0} et {1}, au centime près.',
  decimal_comma: 'Utilisez le point pour les décimales, par exemple 152.25',
})

/** « Prix en dinars algériens »: the card's title for the selling currency. */
export const CURRENCY_PRICE_TITLES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Prix en euros',
  USD: 'Prix en dollars américains',
  AED: 'Prix en dirhams des Émirats arabes unis',
  DZD: 'Prix en dinars algériens',
})

/** The review dialog's subtitle (« Arrondi des prix en dinars algériens (DZD) »). */
export const ROUNDING_DIALOG_SUBTITLES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Arrondi des prix en euros (EUR)',
  USD: 'Arrondi des prix en dollars américains (USD)',
  AED: 'Arrondi des prix en dirhams des Émirats arabes unis (AED)',
  DZD: 'Arrondi des prix en dinars algériens (DZD)',
})

/** A save that would change nothing is not sent. */
export const ROUNDING_FORM_ERRORS = Object.freeze({
  unchanged: 'Cette règle est déjà en vigueur : rien à enregistrer.',
})

// ---- The answers of a write, in the owner's words ------------------------------------------------------------------

export interface ReferenceProblem {
  readonly title: string
  readonly body: string
  /** The password field takes the focus again (and is emptied, as after every attempt). */
  readonly focusPassword: boolean
}

/** Every refusal says first that nothing was recorded, or that the outcome is unknown; never « saved ». */
export const REFERENCE_PROBLEMS: Readonly<Record<Exclude<ReferenceWriteStatus, 'saved'>, ReferenceProblem>> = Object.freeze({
  credentials_refused: { title: 'Mot de passe refusé', body: 'Rien n’a été enregistré. Vérifiez votre mot de passe, puis réessayez.', focusPassword: true },
  session_ended: { title: 'Session terminée', body: 'Votre session a pris fin : rien n’a été enregistré. Reconnectez-vous, puis recommencez.', focusPassword: false },
  reauthentication_required: { title: 'Identité à confirmer', body: 'Votre identité n’a pas pu être confirmée : rien n’a été enregistré. Saisissez à nouveau votre mot de passe.', focusPassword: true },
  conflict: { title: 'Ça a changé entre-temps', body: 'Rien n’a été enregistré. La source, le taux ou l’arrondi a changé entre-temps, ou ce nom est déjà pris. Rechargez la page, vérifiez, puis recommencez.', focusPassword: false },
  invalid: { title: 'Demande refusée', body: 'Le serveur a refusé cette demande : rien n’a été enregistré.', focusPassword: false },
  paused: { title: 'Modifications en pause', body: 'Trop de modifications en peu de temps : rien n’a été enregistré. Réessayez dans quelques minutes.', focusPassword: false },
  unavailable: { title: 'Service indisponible', body: 'Le service ne répond pas pour le moment : rien n’a été enregistré. Réessayez dans un instant.', focusPassword: false },
  network: { title: 'Connexion impossible pour le moment', body: 'La connexion réseau a échoué : rien n’a été enregistré. Vérifiez votre accès à Internet, puis réessayez.', focusPassword: false },
  outcome_unknown: { title: 'Enregistrement non confirmé', body: 'Rechargez la page pour vérifier ce qui a été enregistré avant de réessayer.', focusPassword: false },
})
