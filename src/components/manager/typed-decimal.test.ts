import { describe, expect, it } from 'vitest'

import { readOwnerRate } from '../../domain/exchange-rate'
import { readOwnerUsdPerGram } from '../../domain/gold-quote'
import { readTypedAmountPerGram, readTypedDecimal, readTypedRate, readTypedRoundingStep } from './typed-decimal'

// French accepts one comma or one point; Arabic accepts the point only and refuses a
// comma (Latin, Arabic « ، » or the Arabic decimal separator « ٫ ») rather than guessing. The strict parsers decide the rest.

describe('readTypedDecimal', () => {
  it('reads French as the original readers always did: one comma or one point, white space around ignored', () => {
    expect(readTypedDecimal(' 61,25 ', 'fr')).toEqual({ ok: true, text: '61.25' })
    expect(readTypedDecimal('61.25', 'fr')).toEqual({ ok: true, text: '61.25' })
    expect(readTypedDecimal('61', 'fr')).toEqual({ ok: true, text: '61' })
    expect(readTypedDecimal('1.000,5', 'fr')).toEqual({ ok: false, reason: 'malformed' })
    expect(readTypedDecimal('1,000,5', 'fr')).toEqual({ ok: false, reason: 'malformed' })
  })

  it('refuses every comma in Arabic and never turns it into a point', () => {
    expect(readTypedDecimal('152.25', 'ar')).toEqual({ ok: true, text: '152.25' })
    expect(readTypedDecimal(' 152 ', 'ar')).toEqual({ ok: true, text: '152' })
    for (const text of ['152,25', '152،25', '152٫25', '44,300', '1,000.5']) {
      expect(readTypedDecimal(text, 'ar'), text).toEqual({ ok: false, reason: 'decimal_comma' })
    }
    expect(readTypedDecimal('1.2.3', 'ar')).toEqual({ ok: false, reason: 'malformed' })
  })

  it('refuses what is not a typed text', () => {
    expect(readTypedDecimal('   ', 'fr')).toEqual({ ok: false, reason: 'empty' })
    expect(readTypedDecimal('', 'ar')).toEqual({ ok: false, reason: 'empty' })
    expect(readTypedDecimal(12, 'fr')).toEqual({ ok: false, reason: 'not_a_string' })
    expect(readTypedDecimal(null, 'ar')).toEqual({ ok: false, reason: 'not_a_string' })
  })
})

describe('readTypedAmountPerGram', () => {
  it('gives the same canonical form in both languages when the point is used', () => {
    expect(readTypedAmountPerGram('152.25', 'EUR', 'ar')).toEqual(readTypedAmountPerGram('152,25', 'EUR', 'fr'))
    expect(readTypedAmountPerGram('152.25', 'EUR', 'fr')).toEqual({ ok: true, canonical: '152.2500', units: 1_522_500n })
  })

  it('reads French USD exactly as the frozen original reader does', () => {
    for (const text of ['61,25', '61.25', '61', ' 0,0001 ', '1 000', '-5', '1e3', '100000,00001', '']) {
      const typed = readTypedAmountPerGram(text, 'USD', 'fr')
      const owner = readOwnerUsdPerGram(text)
      expect(typed, text).toEqual(owner)
    }
  })

  it('leaves scale and bounds to the strict parser, in Arabic too', () => {
    expect(readTypedAmountPerGram('1.123456', 'EUR', 'ar')).toEqual({ ok: false, reason: 'excess_scale' })
    expect(readTypedAmountPerGram('0', 'EUR', 'ar')).toEqual({ ok: false, reason: 'not_positive' })
    expect(readTypedAmountPerGram('٦١.٢٥', 'EUR', 'ar')).toEqual({ ok: false, reason: 'malformed' })
    expect(readTypedAmountPerGram('61,25', 'EUR', 'ar')).toEqual({ ok: false, reason: 'decimal_comma' })
  })
})

describe('readTypedRate', () => {
  it('reads French exactly as the existing owner reader does', () => {
    for (const text of [' 1,085 ', '1.085', '146', '1.000,5', '1 000', '   ', '0']) expect(readTypedRate(text, 'fr'), text).toEqual(readOwnerRate(text))
  })

  it('refuses the comma in Arabic, accepts the point', () => {
    expect(readTypedRate('150.25', 'ar')).toEqual({ ok: true, units: 1_502_500_000_000n, canonical: '150.2500000000' })
    expect(readTypedRate('150,25', 'ar')).toEqual({ ok: false, reason: 'decimal_comma' })
  })
})

describe('readTypedRoundingStep', () => {
  it('turns the typed amount into whole minor units', () => {
    expect(readTypedRoundingStep('100', 'DZD', 'fr')).toEqual({ ok: true, minorUnits: 10_000 })
    expect(readTypedRoundingStep('0,05', 'EUR', 'fr')).toEqual({ ok: true, minorUnits: 5 })
    expect(readTypedRoundingStep('0.05', 'EUR', 'ar')).toEqual({ ok: true, minorUnits: 5 })
    expect(readTypedRoundingStep('0.01', 'USD', 'fr')).toEqual({ ok: true, minorUnits: 1 })
  })

  it('refuses a fraction of a minor unit, zero and anything above 10^(e + 4) minor units', () => {
    expect(readTypedRoundingStep('0,005', 'EUR', 'fr')).toEqual({ ok: false, reason: 'excess_scale' })
    expect(readTypedRoundingStep('0', 'EUR', 'fr')).toEqual({ ok: false, reason: 'below_minimum' })
    expect(readTypedRoundingStep('10000', 'DZD', 'fr')).toEqual({ ok: true, minorUnits: 1_000_000 })
    expect(readTypedRoundingStep('10000.01', 'DZD', 'fr')).toEqual({ ok: false, reason: 'above_maximum' })
    expect(readTypedRoundingStep('0,05', 'EUR', 'ar')).toEqual({ ok: false, reason: 'decimal_comma' })
    expect(readTypedRoundingStep('-1', 'EUR', 'fr')).toEqual({ ok: false, reason: 'malformed' })
  })
})
