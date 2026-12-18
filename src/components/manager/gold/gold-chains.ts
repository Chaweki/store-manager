import type { RegistryCurrency } from '../../../domain/currency-registry'
import { formatScaled } from '../../../domain/exact-rational'
import type { Karat } from '../../../domain/gold-quote'
import { analyzeGoldQuoteHistoryV2, LEGACY_GOLD_QUOTE_CURRENCY, STATED_GOLD_QUOTE_CURRENCIES, type GoldQuoteRecordV2 } from '../../../domain/gold-quote-v2'
import { inputBoundsFor } from '../../../domain/pricing-bounds-v2'
import type { GoldQuoteWriteStatus } from '../gold-quote-requests'
import { usesDecimalComma, type ManagerLanguage } from '../language'
import { FIELD_DECIMAL_MESSAGE, type TypedAmountPerGramResult } from '../typed-decimal'

// What « Cours de l’or » shows: one chain per (karat, currency), built on the server from the
// history the existing reader returns (`readGoldQuoteHistoryV2`, src/cms/gold-quotes.ts; no new SQL, no grant), and the
// fixed texts of the page and its dialog. Pure and server-safe: no React, no database, no clock, nothing of src/server.
//
// The chains are checked by `analyzeGoldQuoteHistoryV2` (src/domain/gold-quote-v2.ts): a chain with no active head or
// two, a broken revision sequence or a supersession out of time makes the whole history unreadable (null), and the page
// shows its error, never a guess.

/** One quote of a chain, as the page shows it. The author is the account e-mail. */
export interface GoldQuoteEntryView {
  /** « Cours n° {id} ». */
  readonly id: number
  readonly revision: number
  /** The stored form at the currency's per-gram scale (« 100.0000 »): shown only through `formatAmountPerGram`. */
  readonly amountPerGram: string
  readonly createdAt: string
  readonly createdBy: string
  /** Null for the chain's active quote. */
  readonly supersededAt: string | null
}

/** One (karat, currency) chain: its active quote and every quote, newest first. */
export interface GoldChainView {
  readonly karat: Karat
  readonly currency: RegistryCurrency
  readonly head: GoldQuoteEntryView
  readonly history: readonly GoldQuoteEntryView[]
}

/** « Cours en euros »: the chains of one currency, in karat order. */
export interface GoldCurrencyGroupView {
  readonly currency: RegistryCurrency
  readonly chains: readonly GoldChainView[]
}

/**
 * The order of the currency cards: the stated currencies in registry order, then USD, which is still written in its
 * legacy form (« USD (forme existante) »).
 */
export const GOLD_QUOTE_CURRENCY_ORDER: readonly RegistryCurrency[] = Object.freeze([...STATED_GOLD_QUOTE_CURRENCIES, LEGACY_GOLD_QUOTE_CURRENCY])

function entryOf(record: GoldQuoteRecordV2): GoldQuoteEntryView {
  return Object.freeze({
    id: record.id, revision: record.revision, amountPerGram: record.amountPerGram, createdAt: record.createdAt,
    createdBy: record.createdBy.label, supersededAt: record.supersededAt,
  })
}

/** The cards of the page, or null when the history breaks an invariant (the page then shows its error alert). */
export function goldQuoteGroupsOf(records: readonly GoldQuoteRecordV2[]): GoldCurrencyGroupView[] | null {
  const analysis = analyzeGoldQuoteHistoryV2(records)
  if (!analysis.ok) return null
  return GOLD_QUOTE_CURRENCY_ORDER
    .map((currency): GoldCurrencyGroupView => Object.freeze({
      currency,
      chains: Object.freeze(analysis.history.chains.filter((chain) => chain.currency === currency).map((chain): GoldChainView => Object.freeze({
        karat: chain.karat, currency: chain.currency, head: entryOf(chain.active), history: Object.freeze(chain.quotes.map(entryOf)),
      }))),
    }))
    .filter((group) => group.chains.length > 0)
}

/** The chain of (karat, currency), if the owner has entered a quote for it. */
export function chainIn(groups: readonly GoldCurrencyGroupView[], karat: Karat, currency: RegistryCurrency): GoldChainView | null {
  return groups.find((group) => group.currency === currency)?.chains.find((chain) => chain.karat === karat) ?? null
}

// ---- Texts that name a currency. The currency is always written out, never assumed. ---------------------------------

/** The card's title. */
export const GOLD_GROUP_TITLES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Cours en euros',
  USD: 'Cours en dollars américains',
  AED: 'Cours en dirhams des Émirats arabes unis',
  DZD: 'Cours en dinars algériens',
})

/** The update dialog's title, {0} the karat. */
export const GOLD_UPDATE_TITLES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Mettre à jour le cours de l’or {0} carats en euros',
  USD: 'Mettre à jour le cours de l’or {0} carats en dollars américains',
  AED: 'Mettre à jour le cours de l’or {0} carats en dirhams des Émirats arabes unis',
  DZD: 'Mettre à jour le cours de l’or {0} carats en dinars algériens',
})

/** A chain's history, opened from its line, {0} the karat. */
export const GOLD_HISTORY_TITLES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Or {0} carats en euros · historique',
  USD: 'Or {0} carats en dollars américains · historique',
  AED: 'Or {0} carats en dirhams des Émirats arabes unis · historique',
  DZD: 'Or {0} carats en dinars algériens · historique',
})

/** A chain named outside its card (the dashboard's « Cours à vérifier »), {0} the karat. */
export const GOLD_CHAIN_LABELS: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Or {0} carats en euros',
  USD: 'Or {0} carats en dollars américains',
  AED: 'Or {0} carats en dirhams des Émirats arabes unis',
  DZD: 'Or {0} carats en dinars algériens',
})

/** The field's help (« En euros (EUR), pour un gramme d’or 18 carats. »), {0} the code, {1} the karat. */
export const GOLD_AMOUNT_HELP: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'En euros ({0}), pour un gramme d’or {1} carats.',
  USD: 'En dollars américains ({0}), pour un gramme d’or {1} carats.',
  AED: 'En dirhams des Émirats arabes unis ({0}), pour un gramme d’or {1} carats.',
  DZD: 'En dinars algériens ({0}), pour un gramme d’or {1} carats.',
})

/** An empty field, one message per currency. */
export const GOLD_EMPTY_MESSAGES: Readonly<Record<RegistryCurrency, string>> = Object.freeze({
  EUR: 'Saisissez le cours en euros par gramme.',
  USD: 'Saisissez le cours en dollars US par gramme.',
  AED: 'Saisissez le cours en dirhams par gramme.',
  DZD: 'Saisissez le cours en dinars par gramme.',
})

// ---- The amount field ------------------------------------------------------------------------------------------------

/**
 * The decimal rule under the field, by interface language: in French a comma (a point is read too), in Arabic
 * the point only. Every registry currency has four decimals per gram (e + 2); gold-chains.test.ts checks it.
 */
export const GOLD_DECIMAL_RULES: Readonly<Record<ManagerLanguage, string>> = Object.freeze({
  fr: 'Une virgule pour les décimales, quatre au plus, sans espace ni séparateur de milliers.',
  ar: 'Un point pour les décimales, quatre au plus, sans espace ni séparateur de milliers.',
  en: 'Un point pour les décimales, quatre au plus, sans espace ni séparateur de milliers.',
})

/** The field's messages before anything is sent; the Arabic comma has the one shared typed-decimal message. */
export const GOLD_AMOUNT_MESSAGES = Object.freeze({
  malformedComma: 'Montant non reconnu : chiffres et une virgule décimale, sans espace, signe ni séparateur de milliers (ex. 101,5000).',
  malformedPoint: 'Montant non reconnu : chiffres et un point décimal, sans espace, signe ni séparateur de milliers (ex. 101.5000).',
  excessScale: 'Quatre décimales au maximum.',
  notPositive: 'Le cours doit être supérieur à 0.',
  aboveMaximum: 'Le cours ne peut pas dépasser {0} par gramme.',
  identical: 'Identique au cours actuel : rien à remplacer.',
  commaInArabic: FIELD_DECIMAL_MESSAGE,
})

/** The dialog's other checks before sending (« Ajouter un cours »). */
export const GOLD_CHOICE_MESSAGES = Object.freeze({
  karat: 'Choisissez le titre de l’or.',
  currency: 'Choisissez la monnaie du cours.',
})

// ---- The answers of a write (gold-quote-requests.ts) ----------------------------------------------------------------

export type GoldQuoteProblemStatus = Exclude<GoldQuoteWriteStatus, 'saved'>

export interface GoldQuoteProblem {
  readonly tone: 'info' | 'warning' | 'danger'
  readonly title: string
  readonly body: string
  /** The outcome is unknown: « Recharger la page » is offered, to read the current quote before trying again. */
  readonly reload: boolean
}

/**
 * Every answer but « saved », in the owner's words. « Rien n’a été enregistré » only where the route says so (a refusal
 * before the write, a conflict, an identical amount); after no answer or an unconfirmed one, only « reload and check ».
 */
export const GOLD_QUOTE_PROBLEMS: Readonly<Record<GoldQuoteProblemStatus, GoldQuoteProblem>> = Object.freeze({
  conflict: { tone: 'warning', title: 'Le cours a changé entre-temps', body: 'Rien n’a été enregistré. Vérifiez le cours actuel, puis recommencez.', reload: false },
  unchanged: { tone: 'info', title: 'Rien n’a été enregistré', body: 'Le cours saisi est identique au cours actuel.', reload: false },
  invalid: { tone: 'danger', title: 'Cours refusé', body: 'Le serveur a refusé ce cours : rien n’a été enregistré.', reload: false },
  session_ended: { tone: 'danger', title: 'Session terminée', body: 'Votre session a pris fin : rien n’a été enregistré. Reconnectez-vous, puis recommencez.', reload: false },
  paused: { tone: 'warning', title: 'Modifications en pause', body: 'Les modifications sont en pause : rien n’a été enregistré. Réessayez plus tard.', reload: false },
  unavailable: { tone: 'danger', title: 'Service indisponible', body: 'Le service ne répond pas pour le moment : rien n’a été enregistré. Réessayez dans un instant.', reload: false },
  network: { tone: 'warning', title: 'Connexion interrompue', body: 'La réponse n’est pas arrivée : le cours a peut-être été enregistré. Rechargez la page pour vérifier le cours actuel avant de réessayer.', reload: true },
  outcome_unknown: { tone: 'warning', title: 'Enregistrement non confirmé', body: 'Rechargez la page pour vérifier le cours actuel avant de réessayer.', reload: true },
})

/** What the page announces after a save (« Cours enregistré »). */
export interface GoldQuoteSaved {
  readonly karat: Karat
  readonly currency: RegistryCurrency
  /** The stored form, as sent. */
  readonly amountPerGram: string
  /** True when the chain had no quote before: nothing was replaced. */
  readonly first: boolean
}

/** A field message: a catalogued French text, and for the ceiling the business maximum (canonical) it names. */
export interface GoldAmountMessage {
  readonly message: string
  /** The maximum per gram in the stored form, shown through `formatAmountPerGram` (« 100 000,0000 € »). */
  readonly maximum?: string
}

/** The business maximum per gram of `currency` (`inputBoundsFor`), in its stored form. */
export function goldQuoteMaximum(currency: RegistryCurrency): string {
  const bound = inputBoundsFor(currency).goldQuotePerGram
  return formatScaled(bound.max, bound.scale)
}

/** Why the typed amount cannot be sent, in the owner's words, or null when it can. */
export function goldAmountMessage(read: TypedAmountPerGramResult, currency: RegistryCurrency, language: ManagerLanguage): GoldAmountMessage | null {
  if (read.ok) return null
  switch (read.reason) {
    case 'empty': case 'not_a_string': return { message: GOLD_EMPTY_MESSAGES[currency] }
    case 'malformed': case 'too_long': return { message: usesDecimalComma(language) ? GOLD_AMOUNT_MESSAGES.malformedComma : GOLD_AMOUNT_MESSAGES.malformedPoint }
    case 'excess_scale': return { message: GOLD_AMOUNT_MESSAGES.excessScale }
    case 'not_positive': return { message: GOLD_AMOUNT_MESSAGES.notPositive }
    case 'above_maximum': return { message: GOLD_AMOUNT_MESSAGES.aboveMaximum, maximum: goldQuoteMaximum(currency) }
    case 'decimal_comma': return { message: GOLD_AMOUNT_MESSAGES.commaInArabic }
  }
}

/**
 * `goldAmountMessage`, and an amount identical to the active quote of the chain (`activeAmount`, its stored form), which
 * is not sent: the route would answer « unchanged » and save nothing.
 */
export function goldEntryMessage(read: TypedAmountPerGramResult, currency: RegistryCurrency, language: ManagerLanguage, activeAmount: string | null): GoldAmountMessage | null {
  if (!read.ok) return goldAmountMessage(read, currency, language)
  return activeAmount !== null && activeAmount === read.canonical ? { message: GOLD_AMOUNT_MESSAGES.identical } : null
}
