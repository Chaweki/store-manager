// Fictional quotes only; none is a market price or an acquisition cost.
import { describe, expect, it } from 'vitest'

import { currencyEntry, REGISTRY_CURRENCY_CODES } from '@/domain/currency-registry'
import type { GoldQuoteRecordV2 } from '@/domain/gold-quote-v2'
import { readTypedAmountPerGram, type TypedAmountPerGramResult } from '../typed-decimal'
import {
  chainIn, GOLD_AMOUNT_HELP, GOLD_AMOUNT_MESSAGES, GOLD_DECIMAL_RULES, GOLD_EMPTY_MESSAGES, GOLD_GROUP_TITLES, GOLD_HISTORY_TITLES,
  GOLD_QUOTE_CURRENCY_ORDER, GOLD_QUOTE_PROBLEMS, GOLD_UPDATE_TITLES, goldAmountMessage, goldEntryMessage, goldQuoteGroupsOf, goldQuoteMaximum,
} from './gold-chains'

const OWNER = { id: 1, label: 'proprietaire@exemple.test' }

const RECORDS: GoldQuoteRecordV2[] = [
  { id: 1, karat: 18, currency: 'EUR', form: 'stated', revision: 1, amountPerGram: '100.0000', createdAt: '2026-12-01T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: '2026-12-03T10:00:00.000Z' },
  { id: 2, karat: 22, currency: 'DZD', form: 'stated', revision: 1, amountPerGram: '15000.0000', createdAt: '2026-12-02T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
  { id: 3, karat: 18, currency: 'EUR', form: 'stated', revision: 2, amountPerGram: '101.5000', createdAt: '2026-12-03T10:00:00.000Z', createdBy: OWNER, supersedes: 1, supersededAt: null },
  { id: 4, karat: 18, currency: 'USD', form: 'legacy', revision: 1, amountPerGram: '70.0000', createdAt: '2026-11-20T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
  { id: 5, karat: 24, currency: 'EUR', form: 'stated', revision: 1, amountPerGram: '130.0000', createdAt: '2026-12-04T09:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
]

describe('the chains of « Cours de l’or »', () => {
  it('groups one chain per karat and currency, cards in registry order (stated currencies, then USD), karats in order', () => {
    const groups = goldQuoteGroupsOf(RECORDS)
    expect(groups?.map((group) => group.currency)).toEqual(['EUR', 'DZD', 'USD'])
    expect(groups?.[0].chains.map((chain) => chain.karat)).toEqual([18, 24])
    const euro18 = groups?.[0].chains[0]
    expect(euro18?.head).toEqual({ id: 3, revision: 2, amountPerGram: '101.5000', createdAt: '2026-12-03T10:00:00.000Z', createdBy: OWNER.label, supersededAt: null })
    expect(euro18?.history.map((entry) => entry.id)).toEqual([3, 1])
    expect(euro18?.history[1].supersededAt).toBe('2026-12-03T10:00:00.000Z')
    expect(goldQuoteGroupsOf([])).toEqual([])
  })

  it('fails closed when a chain has no active quote or two', () => {
    const twoHeads = RECORDS.map((record) => (record.id === 1 ? { ...record, supersededAt: null } : record))
    const noHead = RECORDS.map((record) => (record.id === 2 ? { ...record, supersededAt: '2026-12-03T00:00:00.000Z' } : record))
    expect(goldQuoteGroupsOf(twoHeads)).toBeNull()
    expect(goldQuoteGroupsOf(noHead)).toBeNull()
    expect(goldQuoteGroupsOf([{ ...RECORDS[1], form: 'legacy' }])).toBeNull()
  })

  it('finds the chain of a karat and a currency, never one in another currency', () => {
    const groups = goldQuoteGroupsOf(RECORDS) ?? []
    expect(chainIn(groups, 18, 'EUR')?.head.id).toBe(3)
    expect(chainIn(groups, 18, 'USD')?.head.id).toBe(4)
    expect(chainIn(groups, 18, 'DZD')).toBeNull()
    expect(chainIn(groups, 21, 'EUR')).toBeNull()
  })

  it('offers every registry currency once, USD last, and names each one in every text', () => {
    expect([...GOLD_QUOTE_CURRENCY_ORDER].sort()).toEqual([...REGISTRY_CURRENCY_CODES].sort())
    expect(GOLD_QUOTE_CURRENCY_ORDER.at(-1)).toBe('USD')
    for (const texts of [GOLD_GROUP_TITLES, GOLD_UPDATE_TITLES, GOLD_HISTORY_TITLES, GOLD_AMOUNT_HELP, GOLD_EMPTY_MESSAGES]) {
      expect(Object.keys(texts).sort()).toEqual([...REGISTRY_CURRENCY_CODES].sort())
    }
    expect(GOLD_UPDATE_TITLES.EUR).toBe('Mettre à jour le cours de l’or {0} carats en euros')
    expect(GOLD_AMOUNT_HELP.EUR).toBe('En euros ({0}), pour un gramme d’or {1} carats.')
  })
})

describe('the amount field', () => {
  it('has four decimals per gram in every registry currency, as the decimal rule says', () => {
    for (const code of REGISTRY_CURRENCY_CODES) expect(currencyEntry(code).arithmetic.perGramScale, code).toBe(4)
    expect(GOLD_DECIMAL_RULES.fr).toContain('virgule')
    expect(GOLD_DECIMAL_RULES.ar).toContain('point')
  })

  it('names each currency’s business maximum per gram', () => {
    expect(goldQuoteMaximum('EUR')).toBe('100000.0000')
    expect(goldQuoteMaximum('USD')).toBe('100000.0000')
    expect(goldQuoteMaximum('AED')).toBe('1000000.0000')
    expect(goldQuoteMaximum('DZD')).toBe('100000000.0000')
  })

  it('reads a comma in French and only the point in Arabic', () => {
    expect(readTypedAmountPerGram('101,5', 'EUR', 'fr')).toMatchObject({ ok: true, canonical: '101.5000' })
    expect(readTypedAmountPerGram('101.5', 'EUR', 'ar')).toMatchObject({ ok: true, canonical: '101.5000' })
    expect(goldAmountMessage(readTypedAmountPerGram('101,5', 'EUR', 'ar'), 'EUR', 'ar')).toEqual({ message: 'Utilisez le point pour les décimales, par exemple 152.25' })
  })

  it('says why a typed amount cannot be sent, for every reason, in the interface’s decimal rule', () => {
    const failed = (reason: Extract<TypedAmountPerGramResult, { ok: false }>['reason']): TypedAmountPerGramResult => ({ ok: false, reason })
    expect(goldAmountMessage(failed('empty'), 'DZD', 'fr')).toEqual({ message: 'Saisissez le cours en dinars par gramme.' })
    expect(goldAmountMessage(failed('not_a_string'), 'USD', 'fr')).toEqual({ message: 'Saisissez le cours en dollars US par gramme.' })
    expect(goldAmountMessage(failed('malformed'), 'EUR', 'fr')).toEqual({ message: GOLD_AMOUNT_MESSAGES.malformedComma })
    expect(goldAmountMessage(failed('too_long'), 'EUR', 'ar')).toEqual({ message: GOLD_AMOUNT_MESSAGES.malformedPoint })
    expect(goldAmountMessage(failed('excess_scale'), 'EUR', 'fr')).toEqual({ message: 'Quatre décimales au maximum.' })
    expect(goldAmountMessage(failed('not_positive'), 'EUR', 'fr')).toEqual({ message: 'Le cours doit être supérieur à 0.' })
    expect(goldAmountMessage(failed('above_maximum'), 'AED', 'fr')).toEqual({ message: 'Le cours ne peut pas dépasser {0} par gramme.', maximum: '1000000.0000' })
    expect(goldAmountMessage(failed('decimal_comma'), 'EUR', 'ar')).toEqual({ message: GOLD_AMOUNT_MESSAGES.commaInArabic })
    expect(GOLD_AMOUNT_MESSAGES.malformedComma).toContain('101,5000')
    expect(GOLD_AMOUNT_MESSAGES.malformedPoint).toContain('101.5000')
    // The typed reads give the same reasons.
    expect(goldAmountMessage(readTypedAmountPerGram('', 'EUR', 'fr'), 'EUR', 'fr')?.message).toBe('Saisissez le cours en euros par gramme.')
    expect(goldAmountMessage(readTypedAmountPerGram('1.23456', 'EUR', 'fr'), 'EUR', 'fr')?.message).toBe('Quatre décimales au maximum.')
    expect(goldAmountMessage(readTypedAmountPerGram('0', 'EUR', 'fr'), 'EUR', 'fr')?.message).toBe('Le cours doit être supérieur à 0.')
    expect(goldAmountMessage(readTypedAmountPerGram('100000.0001', 'EUR', 'fr'), 'EUR', 'fr')).toEqual({ message: GOLD_AMOUNT_MESSAGES.aboveMaximum, maximum: '100000.0000' })
    expect(goldAmountMessage(readTypedAmountPerGram('100000', 'EUR', 'fr'), 'EUR', 'fr')).toBeNull()
  })

  it('refuses before sending an amount identical to the active quote', () => {
    const read = readTypedAmountPerGram('101,5', 'EUR', 'fr')
    expect(goldEntryMessage(read, 'EUR', 'fr', '101.5000')).toEqual({ message: 'Identique au cours actuel : rien à remplacer.' })
    expect(goldEntryMessage(read, 'EUR', 'fr', '100.0000')).toBeNull()
    expect(goldEntryMessage(read, 'EUR', 'fr', null)).toBeNull()
    expect(goldEntryMessage(readTypedAmountPerGram('x', 'EUR', 'fr'), 'EUR', 'fr', '101.5000')).toEqual({ message: GOLD_AMOUNT_MESSAGES.malformedComma })
  })
})

describe('the answers of a write', () => {
  it('says « nothing saved » only where the route says so, and asks to reload after an unknown outcome', () => {
    const nothingSaved = /rien n’a été enregistré/i
    for (const status of ['conflict', 'unchanged', 'invalid', 'session_ended', 'paused', 'unavailable'] as const) {
      const problem = GOLD_QUOTE_PROBLEMS[status]
      expect(`${problem.title} ${problem.body}`, status).toMatch(nothingSaved)
      expect(problem.reload, status).toBe(false)
    }
    for (const status of ['network', 'outcome_unknown'] as const) {
      const problem = GOLD_QUOTE_PROBLEMS[status]
      expect(`${problem.title} ${problem.body}`, status).not.toMatch(nothingSaved)
      expect(problem.body, status).toContain('Rechargez la page')
      expect(problem.reload, status).toBe(true)
    }
  })
})
