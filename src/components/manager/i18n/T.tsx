'use client'

import { Fragment, type ReactNode } from 'react'

import { useManagerLanguage } from '../useManagerLanguage'
import { builtValueText, matchBuilt, placeholdersOf, resolveChoices, templateParts, translateText, translationOf, type TranslatedLanguage } from './translate'

type TProps = {
  /** A French message as the only child: <T>Produits</T>. */
  children?: ReactNode
  /** A French message with placeholders {0}, {1}…, for a sentence that holds values: m="Réf. {0}". */
  m?: string
  /** Text only, for <option> and other elements that hold no markup: one string, values isolated with Unicode isolates. */
  plain?: boolean
} & {
  /** The values of the placeholders, one prop each (v0 for {0}…): text, numbers or elements, kept as they are. */
  [value: `v${number}`]: ReactNode
}

/**
 * One interface text in the chosen language.
 * - French: the French, unchanged.
 * - English or Arabic with a translation: the translation, each value isolated in its own direction (<bdi>), plural
 *   choices resolved from their count. A message the code built from a catalogued template string is recognised by its
 *   pattern (translate.ts matchBuilt).
 * - Without one: the French, marked lang="fr" and isolated left to right as one unit. Never blank, never a key.
 * It reads the language from the client store, so a switch re-renders only the texts: the page, its entries, an open
 * dialog and any pending save stay as they are. A child that is not a string is shown unchanged.
 */
export function T(props: TProps) {
  const { children, m } = props
  const language = useManagerLanguage()
  const message = m ?? (typeof children === 'string' ? children : undefined)
  if (message === undefined) return <>{children}</>
  const value = (index: number): ReactNode => props[`v${index}`]
  if (props.plain) {
    const count = Math.max(-1, ...placeholdersOf(message)) + 1
    return <>{translateText(language, message, Array.from({ length: count }, (_, index) => plainValue(value(index))))}</>
  }
  if (language === 'fr') return <>{render(message, value, false)}</>
  const translated = translationOf(language, message)
  if (translated) return <>{render(resolveChoices(translated, (index) => value(index)), (index) => translatedValue(language, value(index)), true)}</>
  // A template given in m is a message, not a built text; only a filled text is matched against the built patterns.
  const built = m === undefined || !/\{\d+\}/.test(m) ? matchBuilt(message, language) : null
  if (built) return <>{render(resolveChoices(built.template, (index) => built.values[index]), (index) => capturedValue(language, built.values[index]), true)}</>
  // Not in the catalogue. Arabic text (product content) is shown as it is; a value without letters (an amount, a count)
  // is isolated left to right; anything else is French, marked and isolated.
  if (/\p{Script=Arabic}/u.test(message)) return <>{render(message, value, false)}</>
  // A code (« FR », « EUR », « USD »), which the catalogue leaves out as it is not a message, is isolated the same way.
  if (!/\p{L}{2}/u.test(message) || /^[A-Z0-9_.-]+$/.test(message)) return <bdi dir="ltr">{render(message, value, false)}</bdi>
  // In English, a text the code already wrote in English ("today at 10:42 AM") is not marked French.
  if (language === 'en' && !looksFrench(message)) return <>{render(message, value, false)}</>
  return <span lang="fr" dir="ltr">{render(message, value, false)}</span>
}

/** <T plain> holds text only: an element value would print « [object Object] », so it is refused visibly. */
function plainValue(value: ReactNode): string {
  if (value === null || value === undefined || value === false) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  throw new Error('<T plain> takes text and number values only')
}

function render(template: string, value: (index: number) => ReactNode, isolate: boolean): ReactNode {
  const parts = templateParts(template)
  if (parts.length === 1 && typeof parts[0] === 'string') return parts[0]
  return parts.map((part, index) => typeof part === 'string'
    ? <Fragment key={`t${index}`}>{part}</Fragment>
    // Keyed by position: a template may use one value twice (« … {0}. … multiple de {0} … »).
    : <Fragment key={`v${part}.${index}`}>{isolate ? <bdi>{value(part)}</bdi> : value(part)}</Fragment>)
}

/**
 * A text value inside a translated sentence: interface text (a count or phrase the code adds, a catalogued label) in the
 * chosen language; any other Latin text (a reference) marked French; numbers, amounts, Arabic and elements as they are.
 */
function translatedValue(language: TranslatedLanguage, value: ReactNode): ReactNode {
  // A text value is interface text (a step, a tax mode, a revision); store content is passed as <Content>, never as a
  // string, so a name is never translated here.
  return typeof value === 'string' ? textValue(language, value, true) : value
}

/** A value read from a built text may be a name: only built counts and phrases are translated. */
function capturedValue(language: TranslatedLanguage, value: string): ReactNode {
  return textValue(language, value, false)
}

function textValue(language: TranslatedLanguage, value: string, label: boolean): ReactNode {
  const text = builtValueText(language, value) ?? (label ? labelText(language, value) : null)
  if (text !== null) return text
  return isFrench(value) && (language !== 'en' || looksFrench(value)) ? <span lang="fr" dir="ltr">{value}</span> : value
}

/** A catalogued label passed as a value, exactly as catalogued (a lower-cased label is catalogued lower-cased). */
function labelText(language: TranslatedLanguage, value: string): string | null {
  const core = value.trim()
  const text = core ? translationOf(language, core) : null
  if (!text) return null
  const start = value.indexOf(core)
  return value.slice(0, start) + text + value.slice(start + core.length)
}

/** Latin text that is not a code (« EUR », « FR »): French, or a name or reference marked as French. */
const isFrench = (value: string) => LATIN.test(value) && !CODE.test(value)

/**
 * French by its accented letters or its small words: in the English interface, where untranslated Latin text may be
 * English the code wrote ("today at 10:42 AM") or French, only the French is marked lang="fr".
 */
const FRENCH_MARKS = /[àâçéèêëîïôûùüÿœæ«»]|\b(?:le|la|les|des|du|un|une|et|à|au|aux|de|d’|l’|pour|avec|sur|dans|aucun|aucune|votre|vos|ce|cette|est|sont|pas|ou|par|en)\b/i
const looksFrench = (value: string) => FRENCH_MARKS.test(value)
const CODE = /^[A-Z0-9_.-]+$/
const LATIN = /\p{Script=Latin}/u
