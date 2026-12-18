// The reference pages' view, built from the readers' records: the chains of each source and their heads,
// the store rules for the selling currency, the map a save sends back, the names checked before sending, the worked
// rounding example (the engine's own rounding), and the shared typed-decimal message for an Arabic comma.
import { describe, expect, it } from 'vitest'

import { readTypedRate, readTypedRoundingStep, FIELD_DECIMAL_MESSAGE } from '../typed-decimal'
import {
  chainOf, checkSourceLabel, exampleStep, EXAMPLE_TAX_PERCENT, incrementIn, incrementsWith, LABEL_ERRORS, NO_STEP_EXAMPLE_MINOR,
  quickSteps, RATE_ERRORS, rateSourcesOf, REFERENCE_PROBLEMS, roundingExample, roundingViewOf, STEP_ERRORS, typedStepOf,
  type ProfileInput, type RateInput, type StoreRulesInput,
} from './reference-view'

const owner = { label: 'proprietaire@exemple.test' }
const profile = (id: number, label: string, kind: ProfileInput['kind'], deactivated = false): ProfileInput => ({
  id, kind, label, createdAt: '2026-11-28T10:00:00.000Z', createdBy: owner,
  deactivation: deactivated ? { at: '2026-11-26T10:00:00.000Z', by: owner } : null,
})
const rate = (id: number, profileId: number, base: RateInput['base'], quote: RateInput['quote'], value: string, revision: number, superseded: boolean): RateInput => ({
  id, profileId, base, quote, rate: value, revision, supersededAt: superseded ? '2026-12-03T09:40:00.000Z' : null, createdAt: '2026-12-01T09:40:00.000Z', createdBy: owner,
})
const rules = (id: number, revision: number, increments: StoreRulesInput['increments'], superseded: boolean): StoreRulesInput => ({
  id, revision, increments, supersededAt: superseded ? '2026-12-01T15:10:00.000Z' : null, createdAt: '2026-11-20T11:02:00.000Z', createdBy: owner,
})

describe('reference view · « Taux de change »', () => {
  const profiles = [profile(3, 'Banque B (fictive)', 'official', true), profile(2, 'Atelier Sud (fictif)', 'supplier'), profile(1, 'Banque A (fictive)', 'official')]
  const rates = [
    rate(1, 1, 'EUR', 'DZD', '149.0000000000', 1, true), rate(2, 1, 'EUR', 'DZD', '150.0000000000', 2, false),
    rate(4, 1, 'USD', 'DZD', '138.5000000000', 1, false), rate(6, 2, 'EUR', 'DZD', '152.2500000000', 1, false),
    rate(5, 3, 'EUR', 'DZD', '149.1000000000', 1, false),
  ]

  it('groups each source’s rates into one chain per pair, with its single active entry as head', () => {
    const sources = rateSourcesOf(profiles, rates)
    expect(sources?.map((source) => source.id)).toEqual([1, 2, 3])
    const [bankA, workshop, bankB] = sources ?? []
    expect(bankA.chains.map((chain) => [chain.base, chain.quote, chain.head.id, chain.head.rate])).toEqual([['EUR', 'DZD', 2, '150.0000000000'], ['USD', 'DZD', 4, '138.5000000000']])
    expect(bankA.createdBy).toBe('proprietaire@exemple.test')
    expect(workshop.chains).toHaveLength(1)
    expect(bankB.deactivation).toEqual({ at: '2026-11-26T10:00:00.000Z', by: 'proprietaire@exemple.test' })
    expect(chainOf(bankA, 'USD', 'DZD')?.head.id).toBe(4)
    expect(chainOf(bankA, 'DZD', 'USD')).toBeNull()
  })

  it('refuses records that disagree rather than guess: an unknown source, a chain with no head or two', () => {
    expect(rateSourcesOf(profiles, [...rates, rate(9, 99, 'EUR', 'USD', '1.0800000000', 1, false)])).toBeNull()
    expect(rateSourcesOf(profiles, [rate(1, 1, 'EUR', 'DZD', '149.0000000000', 1, true)])).toBeNull()
    expect(rateSourcesOf(profiles, [rate(1, 1, 'EUR', 'DZD', '149.0000000000', 1, false), rate(2, 1, 'EUR', 'DZD', '150.0000000000', 2, false)])).toBeNull()
    expect(rateSourcesOf([], [])).toEqual([])
  })

  it('checks a source name as stored, and free among the active sources whatever its case', () => {
    expect(checkSourceLabel('  Banque C (fictive) ', ['Banque A (fictive)'])).toEqual({ ok: true, label: 'Banque C (fictive)' })
    expect(checkSourceLabel('   ', [])).toEqual({ ok: false, message: LABEL_ERRORS.empty })
    expect(checkSourceLabel('x'.repeat(257), [])).toEqual({ ok: false, message: LABEL_ERRORS.tooLong })
    expect(checkSourceLabel('Banque​A', [])).toEqual({ ok: false, message: LABEL_ERRORS.character })
    expect(checkSourceLabel('banque a (fictive)', ['Banque A (fictive)'])).toEqual({ ok: false, message: LABEL_ERRORS.taken })
    // A deactivated source's name is free again: only active names are passed.
    expect(checkSourceLabel('Banque B (fictive)', ['Banque A (fictive)']).ok).toBe(true)
  })

  it('gives every rate failure a message, the Arabic comma the one shared typed-decimal message', () => {
    expect(RATE_ERRORS.decimal_comma).toBe(FIELD_DECIMAL_MESSAGE)
    const comma = readTypedRate('152,25', 'ar')
    expect(comma.ok ? null : RATE_ERRORS[comma.reason]).toBe(FIELD_DECIMAL_MESSAGE)
    for (const text of ['', '1 000', '-3', '0', '1,12345678901']) {
      const typed = readTypedRate(text, 'fr')
      expect(typed.ok).toBe(false)
      if (!typed.ok) expect(RATE_ERRORS[typed.reason]).toBeTruthy()
    }
    const ok = readTypedRate('152,25', 'fr')
    expect(ok.ok && ok.canonical).toBe('152.2500000000')
  })
})

describe('reference view · « Arrondi des prix »', () => {
  const history = [rules(1, 1, {}, true), rules(2, 2, { DZD: 10000, EUR: 5 }, false)]

  it('reads the active revision and the history, newest first, for the selling currency (absent = 1)', () => {
    const view = roundingViewOf(history, 'DZD')
    expect(view?.current).toMatchObject({ id: 2, revision: 2, increments: { DZD: 10000, EUR: 5 } })
    expect(view?.history.map((entry) => [entry.revision, entry.increment, entry.current])).toEqual([[2, 10000, true], [1, 1, false]])
    expect(incrementIn(view?.current?.increments, 'USD')).toBe(1)
    expect(roundingViewOf([], 'DZD')).toEqual({ currency: 'DZD', current: null, history: [] })
    expect(roundingViewOf([rules(1, 1, {}, true)], 'DZD')).toBeNull()
    expect(roundingViewOf([rules(1, 1, {}, false), rules(2, 2, {}, false)], 'DZD')).toBeNull()
  })

  it('sends the whole active map back with one change; no step is the currency left out', () => {
    const view = roundingViewOf(history, 'DZD')
    expect(incrementsWith(view?.current ?? null, 'DZD', 100000)).toEqual({ DZD: 100000, EUR: 5 })
    expect(incrementsWith(view?.current ?? null, 'DZD', 1)).toEqual({ EUR: 5 })
    expect(incrementsWith(null, 'DZD', 10000)).toEqual({ DZD: 10000 })
    expect(view?.current?.increments).toEqual({ DZD: 10000, EUR: 5 })
  })

  it('works the page’s example with the engine’s rounding: 44 268 → 44 300, the tie up, and the price before tax', () => {
    expect(roundingExample('DZD', 10000)).toEqual({ before: 4426800, after: 4430000, halfway: { before: 4425000, after: 4430000 }, net: 3722689 })
    expect(roundingExample('DZD', 100000)).toMatchObject({ after: 4400000 })
    expect(roundingExample('DZD', 3).halfway).toBeNull()
    expect(EXAMPLE_TAX_PERCENT).toBe(19)
    expect(NO_STEP_EXAMPLE_MINOR).toBe(4426847)
  })

  it('proposes steps without needless zeros, typed by language, and reads them back', () => {
    expect(quickSteps('DZD')).toEqual([1000, 10000, 100000])
    expect(exampleStep('DZD')).toBe(10000)
    expect(typedStepOf(10000, 'DZD', 'fr')).toBe('100')
    expect(typedStepOf(5, 'EUR', 'fr')).toBe('0,05')
    expect(typedStepOf(5, 'EUR', 'ar')).toBe('0.05')
    expect(typedStepOf(150, 'EUR', 'fr')).toBe('1,5')
    for (const [minor, currency] of [[10000, 'DZD'], [5, 'EUR'], [150, 'EUR']] as const) {
      for (const language of ['fr', 'ar'] as const) {
        const read = readTypedRoundingStep(typedStepOf(minor, currency, language), currency, language)
        expect(read).toEqual({ ok: true, minorUnits: minor })
      }
    }
  })

  it('gives every step failure a message, the Arabic comma the shared one', () => {
    expect(STEP_ERRORS.decimal_comma).toBe(FIELD_DECIMAL_MESSAGE)
    for (const text of ['', '25 000', '0', '10000,01', '0,001', '100,5']) {
      const typed = readTypedRoundingStep(text, 'DZD', text === '100,5' ? 'ar' : 'fr')
      expect(typed.ok).toBe(false)
      if (!typed.ok) expect(STEP_ERRORS[typed.reason]).toBeTruthy()
    }
  })
})

describe('reference view · the answers', () => {
  it('says « nothing was recorded » for every refusal, and never « saved » when the outcome is unknown', () => {
    for (const [status, problem] of Object.entries(REFERENCE_PROBLEMS)) {
      if (status === 'outcome_unknown') continue
      expect(`${problem.title} ${problem.body}`, status).toMatch(/[Rr]ien n’a été enregistré/)
    }
    expect(REFERENCE_PROBLEMS.outcome_unknown.body).toContain('Rechargez la page pour vérifier')
    expect(REFERENCE_PROBLEMS.outcome_unknown.body).not.toMatch(/enregistré\.|Rien n’a été/)
    expect(REFERENCE_PROBLEMS.credentials_refused.focusPassword).toBe(true)
    expect(REFERENCE_PROBLEMS.reauthentication_required.focusPassword).toBe(true)
  })
})
