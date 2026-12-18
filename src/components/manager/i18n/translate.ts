// The Manager's interface text in English, French and Arabic.
//
// The French text in the source is the message: the catalogues map each French message to its English (catalogue-en.ts)
// and its Arabic (catalogue.ts). A message without a translation shows in French, marked French (and, in Arabic,
// isolated left to right); it is never blank and never a key. Placeholders {0}, {1}… stand for the values a sentence
// holds, so a translation can put them in its own order. An English template may also hold a plural choice,
// {n|one|other}: `one` when the value n is 1, `other` otherwise; French plural endings passed as values are left out.
// Server-safe: no React, no browser API.
//
// Messages the code builds from template strings (`Texte trop long : ${limit} caractères au plus.`) reach the screen
// already filled. They are catalogued as patterns ("Texte trop long : {0} caractères au plus.", BUILT_AR, BUILT_EN) and
// recognised here, so the helpers that build them keep returning French and need no change.

import type { ManagerLanguage } from '../language'
import { BUILT_VALUE_MESSAGES } from './built-values'
import { BUILT_AR, MESSAGES_AR, PLURAL_ENDINGS } from './catalogue'
import { BUILT_EN, MESSAGES_EN } from './catalogue-en'

/** The languages translated from the French source. */
export type TranslatedLanguage = Exclude<ManagerLanguage, 'fr'>

const CATALOGUES: Readonly<Record<TranslatedLanguage, { readonly messages: Readonly<Record<string, string | null>>; readonly built: Readonly<Record<string, string | null>> }>> = {
  en: { messages: MESSAGES_EN, built: BUILT_EN },
  ar: { messages: MESSAGES_AR, built: BUILT_AR },
}

/**
 * The Arabic interface text is provisional, shown « non relu » (not reviewed), until a qualified Arabic reviewer approves
 * it. No reviewer is named yet. Approval is a change here.
 */
export const ARABIC_REVIEW: { readonly status: 'provisional' | 'approved'; readonly reviewer: string | null } = { status: 'provisional', reviewer: null }

const PLACEHOLDER = /\{(\d+)\}/g
const HAS_PLACEHOLDER = /\{\d+\}/
const ARABIC = /\p{Script=Arabic}/u

const own = (catalogue: Readonly<Record<string, string | null>>, message: string) => (Object.prototype.hasOwnProperty.call(catalogue, message) ? catalogue[message] : null) || null

/** The translation of a French message, or null when the catalogue has none (unknown or not yet translated). */
export function translationOf(language: TranslatedLanguage, message: string): string | null {
  return own(CATALOGUES[language].messages, message)
}

/** The Arabic of a French message, or null when the catalogue has none (unknown or not yet translated). */
export function arabicOf(message: string): string | null {
  return translationOf('ar', message)
}

/** The English of a French message, or null when the catalogue has none. */
export function englishOf(message: string): string | null {
  return translationOf('en', message)
}

/** The template with each {n} replaced by values[n]; a missing value leaves its placeholder visible. */
export function fill(template: string, values: readonly string[]): string {
  return template.replace(PLACEHOLDER, (placeholder, index: string) => values[Number(index)] ?? placeholder)
}

const CHOICE = /\{(\d+)\|([^|{}]*)\|([^|{}]*)\}/g

/** Whether a count value is exactly one: a number, or a text whose digits (grouping spaces aside) read 1. */
function isOne(value: unknown): boolean {
  if (typeof value === 'number') return value === 1
  if (typeof value === 'bigint') return value === BigInt(1)
  if (typeof value !== 'string') return false
  const digits = value.replace(/[\s\u00a0\u202f\u2066-\u2069]/g, '')
  return /^[+]?0*1(?:[.,]0+)?$/.test(digits)
}

/** The template with each plural choice {n|one|other} resolved from the value n; placeholders are left for fill. */
export function resolveChoices(template: string, valueAt: (index: number) => unknown): string {
  return template.replace(CHOICE, (_choice, index: string, one: string, other: string) => (isOne(valueAt(Number(index))) ? one : other))
}

// Unicode isolates for plain text, where no element can carry dir: LRI…PDI keeps a French fallback left to right as one
// unit, FSI…PDI lets each value take its own direction inside an Arabic sentence.
const LRI = String.fromCodePoint(0x2066)
const FSI = String.fromCodePoint(0x2068)
const PDI = String.fromCodePoint(0x2069)

/** A built message recognised by its pattern: its translated template and the values read from the French, by index. */
export type BuiltMatch = { template: string; values: string[] }

type Pattern = { template: string; regex: RegExp; order: number[]; size: number; adjacent: number[]; restricted: number[] }
const patterns = new Map<TranslatedLanguage, Pattern[]>()
const recognised = new Map<TranslatedLanguage, Map<string, BuiltMatch | null>>()

const BUILT_VALUES: ReadonlySet<string> = new Set(BUILT_VALUE_MESSAGES)

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The pattern of a built message. A value never spans the text that follows it ("Or {0} carats" does not read
 * "Or 18 carats, Or 22 carats"), and a value of a pattern of one word ("{0} photos", "Photo {0}", "Examiner {0}…") is
 * restricted: it may hold letters only when it is itself a recognised built text or phrase (« la façon »), unless it is
 * quoted (« {0} »), so a name or a file name is never mistaken for it. A French plural ending (PLURAL_ENDINGS:
 * "bijou{1}") takes at most three letters ("", "s", "x").
 */
function patternOf(french: string): { regex: RegExp; restricted: number[] } {
  const restricted: number[] = []
  let position = -1
  const parts = templateParts(french)
  const endings = Object.hasOwn(PLURAL_ENDINGS, french) ? PLURAL_ENDINGS[french] : []
  const words = french.replace(PLACEHOLDER, ' ').match(/\p{L}+/gu)?.length ?? 0
  const source = parts.map((part, index) => {
    if (typeof part === 'string') return escapeRegExp(part)
    position += 1
    const before = parts[index - 1]
    const after = parts[index + 1]
    if (endings.includes(part)) return '(\\p{L}{0,3})'
    if (words < 2 && !(typeof before === 'string' && /«\s*$/.test(before))) restricted.push(position)
    const next = typeof after === 'string' ? after.trim() : ''
    return /\p{L}/u.test(next) ? `((?:(?!${escapeRegExp(next)})[\\s\\S])*?)` : '([\\s\\S]*?)'
  }).join('')
  return { regex: new RegExp(`^${source}$`, 'u'), restricted }
}

function builtPatterns(language: TranslatedLanguage): Pattern[] {
  const known = patterns.get(language)
  if (known) return known
  // A pattern with no text of its own ("{0}{1}") would match anything: never a built message.
  const list = Object.entries(CATALOGUES[language].built).flatMap(([french, template]) => template && HAS_PLACEHOLDER.test(french) && french.replace(PLACEHOLDER, '').trim()
    ? [{ template, ...patternOf(french), order: templateParts(french).filter((part): part is number => typeof part === 'number'), size: french.replace(PLACEHOLDER, '').length, adjacent: adjacentPairs(french) }]
    : [])
  // The most specific pattern first: "{0} : photo prête." before "{0} photo".
  list.sort((a, b) => b.size - a.size)
  patterns.set(language, list)
  return list
}

/**
 * The positions (in template order) of placeholders followed by another placeholder after a single space ("{0} {1}"):
 * the pattern alone cannot tell where the first value ends.
 */
function adjacentPairs(french: string): number[] {
  const parts = templateParts(french)
  const pairs: number[] = []
  let position = -1
  parts.forEach((part, index) => {
    if (typeof part !== 'number') return
    position += 1
    if (parts[index + 1] === ' ' && typeof parts[index + 2] === 'number') pairs.push(position)
  })
  return pairs
}

/**
 * Two values separated by a single space ("3 autres sessions" "ont été déconnectées"): the pattern's lazy match ends
 * the first at its first space. Of every split of the joined text at a space, the one whose two halves are most often
 * recognised built texts wins; the first split when none is.
 */
function resplit(language: TranslatedLanguage, first: string, second: string): [string, string] {
  const joined = `${first} ${second}`
  let best: [string, string] = [first, second]
  let bestScore = -1
  for (let index = joined.indexOf(' '); index >= 0; index = joined.indexOf(' ', index + 1)) {
    const left = joined.slice(0, index)
    const right = joined.slice(index + 1)
    const score = (builtValueText(language, left) ? 1 : 0) + (builtValueText(language, right) ? 1 : 0)
    if (score > bestScore) [best, bestScore] = [[left, right], score]
  }
  return best
}

/** The translation of a message the code built from a catalogued template string, with its values; null otherwise. */
export function matchBuilt(message: string, language: TranslatedLanguage = 'ar'): BuiltMatch | null {
  let cache = recognised.get(language)
  if (!cache) recognised.set(language, cache = new Map())
  const known = cache.get(message)
  if (known !== undefined) return known
  let found: BuiltMatch | null = null
  for (const pattern of builtPatterns(language)) {
    const result = pattern.regex.exec(message)
    if (!result) continue
    const captured = result.slice(1)
    for (const position of pattern.adjacent) [captured[position], captured[position + 1]] = resplit(language, captured[position], captured[position + 1])
    // A restricted value with letters must be interface text the catalogue knows, never a name.
    if (pattern.restricted.some((position) => /\p{L}/u.test(captured[position]) && builtValueText(language, captured[position]) === null)) continue
    const values: string[] = []
    pattern.order.forEach((index, position) => { values[index] = captured[position] })
    found = { template: pattern.template, values }
    break
  }
  if (cache.size >= 1000) cache.clear()
  cache.set(message, found)
  return found
}

/**
 * The translation of a value inside a built sentence, when the value is itself built text: a phrase or a count the code
 * puts in ("au moins", "3 autres sessions"), catalogued with the built messages. Anything else (a name, an amount, a
 * reference) is not translated: null. Surrounding spaces and punctuation stay where they are.
 */
export function builtValueText(language: TranslatedLanguage, value: string): string | null {
  const core = value.trim()
  if (!core) return null
  const built = CATALOGUES[language].built
  // A label lower-cased to sit inside a French sentence ("révision 3") is read as the catalogued label ("Révision 3").
  const capitalized = core.charAt(0).toUpperCase() + core.slice(1)
  let text: string | null = null
  for (const form of capitalized === core ? [core] : [core, capitalized]) {
    const phrase = BUILT_VALUES.has(form) ? translationOf(language, form) : null
    const nested = own(built, form) || phrase ? null : matchBuilt(form, language)
    text = own(built, form) ?? phrase ?? (nested && filledBuilt(language, nested))
    // In English the label stays lower case inside the sentence ("revision 3"), as it was in the French.
    if (text && form !== core && language === 'en') text = text.charAt(0).toLowerCase() + text.slice(1)
    if (text) break
  }
  if (!text) return null
  const start = value.indexOf(core)
  return value.slice(0, start) + text + value.slice(start + core.length)
}

/** The Arabic of a value inside a built sentence (builtValueText). */
export function builtValueArabic(value: string): string | null {
  return builtValueText('ar', value)
}

/** A recognised built message in its translation: the counts and phrases it holds translated, each value isolated in Arabic. */
function filledBuilt(language: TranslatedLanguage, built: BuiltMatch): string {
  const template = resolveChoices(built.template, (index) => built.values[index])
  return fill(template, built.values.map((value) => {
    const text = builtValueText(language, value) ?? value
    return language === 'ar' ? `${FSI}${text}${PDI}` : text
  }))
}

/**
 * For plain strings (attributes such as aria-label or placeholder, page titles): the translation with its values (each
 * isolated in Arabic), or the French when there is none (isolated left to right in Arabic). In French, the French
 * unchanged.
 */
export function translateText(language: ManagerLanguage, message: string, values: readonly string[] = []): string {
  if (language === 'fr') return fill(message, values)
  const translated = translationOf(language, message)
  // The caller's values are kept as they are: a name stays a name; a label is translated by the caller (ts(label)).
  if (translated) return fill(resolveChoices(translated, (index) => values[index]), language === 'ar' ? values.map((value) => `${FSI}${value}${PDI}`) : values)
  // The values read from a built text: the counts and phrases the code put in are translated.
  const built = values.length === 0 ? matchBuilt(message, language) : null
  if (built) return filledBuilt(language, built)
  // Already Arabic (content, or a text translated by the caller): shown as it is.
  if (ARABIC.test(message)) return fill(message, values)
  return language === 'ar' ? `${LRI}${fill(message, values)}${PDI}` : fill(message, values)
}

/** The parts of a template: text, and the index of each placeholder, in the template's order. */
export function templateParts(template: string): (string | number)[] {
  return template.split(PLACEHOLDER).map((part, index) => (index % 2 === 1 ? Number(part) : part)).filter((part) => part !== '')
}

/** The placeholders a template uses (plural choices aside), sorted, for checking that a translation keeps them all. */
export function placeholdersOf(template: string): number[] {
  return [...template.replace(CHOICE, '').matchAll(PLACEHOLDER)].map((match) => Number(match[1])).sort((a, b) => a - b)
}

/** The count placeholders a template's plural choices name. */
export function choicesOf(template: string): number[] {
  return [...template.matchAll(CHOICE)].map((match) => Number(match[1]))
}
