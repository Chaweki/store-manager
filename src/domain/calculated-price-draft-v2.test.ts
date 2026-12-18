// Engine v2 drafts: identity, snapshot (evidence and bindings by value), digest (its pure part) and reader dispatch.
// Ids, labels, quotes and rates are fictional.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CALCULATED_DRAFT_ENGINE, calculationDigestText, evidenceOf } from './calculated-price-draft'
import { calculatePrice } from './calculated-pricing'
import { calculatePriceV2, type CalculatedPriceV2, type PricingInputV2 } from './calculated-pricing-v2'
import {
  PROFILE_KINDS,
  R29_ENGINE_ID,
  calculationDigestTextV2,
  checkBindingsV2,
  evidenceOfV2,
  isCalculatedDraftEvidenceV2,
  isStoredProfileLabel,
  parseSignedRationalText,
  readDraftEvidence,
  signedRationalText,
  type DraftBindingsV2,
  type ProfileKind,
} from './calculated-price-draft-v2'
import { rational } from './exact-rational'

const charge = { category: 'setting' as const, identity: { kind: 'invoice_line' as const, supplierId: 'Atelier fictif DEMO', invoiceId: 'F-DEMO-1', lineId: '1' } }

const directInput: PricingInputV2 = {
  sellingCurrency: 'USD', karat: 18, netWeightGrams: '4.2',
  gold: { mode: 'direct', quote: { karat: 18, currency: 'USD', amountPerGram: '76.5' } },
  making: { kind: 'fixed', amount: '50' }, charges: [{ ...charge, amount: '30' }],
  method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' },
}

const convertedInput = (increment = 1): PricingInputV2 => ({
  sellingCurrency: 'DZD', karat: 18, netWeightGrams: '2',
  gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '100' }, rate: { base: 'EUR', quote: 'DZD', rate: '150' } },
  making: { kind: 'fixed', amount: '1000' }, charges: [],
  method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '19' },
  increment,
})

function priced(input: PricingInputV2): CalculatedPriceV2 {
  const result = calculatePriceV2(input)
  if (!result.ok) throw new Error(JSON.stringify(result.errors))
  return result.value
}

const directBindings: DraftBindingsV2 = {
  quote: { quoteId: 7, karat: 18, currency: 'USD', revision: 3, amountPerGram: '76.5000' },
  profile: null,
  rateEntry: null,
  storeRules: { kind: 'none', increment: 1 },
}

const convertedBindings = (kind: ProfileKind = 'market', increment = 1): DraftBindingsV2 => ({
  quote: { quoteId: 12, karat: 18, currency: 'EUR', revision: 1, amountPerGram: '100.0000' },
  profile: { profileId: 4, kind, label: 'Profil fictif' },
  rateEntry: { rateEntryId: 9, revision: 2, base: 'EUR', quote: 'DZD', rate: '150.0000000000', direction: 'reference_to_selling' },
  storeRules: increment === 1 ? { kind: 'none', increment: 1 } : { kind: 'revision', revisionId: 1, revision: 1, increment },
})

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

describe('engine identity', () => {
  it('is new, and engine v1’s identifier is unchanged', () => {
    expect(R29_ENGINE_ID).toBe('r29-multi-currency-pricing-v1')
    expect(CALCULATED_DRAFT_ENGINE).toBe('v2-09-phase1-calculated-pricing')
    expect(R29_ENGINE_ID).not.toBe(CALCULATED_DRAFT_ENGINE)
  })
})

describe('reader dispatch', () => {
  const v1 = calculatePrice({
    pricingCurrency: 'USD', karat: 18, netWeightGrams: '4.2', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '76.5' },
    making: { kind: 'fixed', amountUsd: '50' }, charges: [{ ...charge, amountUsd: '30' }],
    method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' },
  })
  if (!v1.ok) throw new Error('fixture')
  const v1Evidence = evidenceOf(v1.value)
  const v2Evidence = evidenceOfV2(priced(convertedInput()))

  it('sends engine v1 evidence to engine v1’s validator and engine v2 evidence to engine v2’s', () => {
    expect(readDraftEvidence(v1Evidence)).toEqual({ ok: true, engine: 'v1', evidence: v1Evidence })
    expect(readDraftEvidence(v2Evidence)).toEqual({ ok: true, engine: 'v2', evidence: v2Evidence })
  })

  it('fails closed on any other identifier or shape', () => {
    for (const value of [
      { ...v2Evidence, engine: 'r29-multi-currency-pricing-v2' },
      { ...v1Evidence, engine: R29_ENGINE_ID },
      { ...v2Evidence, engine: CALCULATED_DRAFT_ENGINE },
      { ...v2Evidence, extra: '1/1' },
      { ...v2Evidence, legalTaxRule: 'validated' },
      { ...v2Evidence, goldValue: '2/4' },
      { ...v2Evidence, exactNet: '-1/1' },
      { ...v2Evidence, rate: '0/1' },
      { ...v2Evidence, rule: { ...v2Evidence.rule, currency: 'GBP' } },
      { ...v2Evidence, rule: { ...v2Evidence.rule, increment: 0 } },
      null, 'evidence', [], {},
    ]) expect(readDraftEvidence(value)).toEqual({ ok: false, reason: 'unreadable' })
  })
})

describe('evidence', () => {
  it('holds every exact term, the rate, the signed increment adjustment and the rule', () => {
    const evidence = evidenceOfV2(priced(convertedInput(10_000)))
    expect(evidence).toEqual({
      engine: R29_ENGINE_ID,
      goldValueReference: '200/1',
      rate: '150/1',
      goldValue: '30000/1',
      makingCost: '1000/1',
      chargesTotal: '0/1',
      valuationBasis: '31000/1',
      formulaOutput: '37200/1',
      exactNet: '37200/1',
      exactGross: '44268/1',
      incrementAdjustment: '32/1',
      rule: { currency: 'DZD', exponent: 2, mode: 'half-up', increment: 10_000 },
      legalTaxRule: 'unsupported',
    })
    expect(isCalculatedDraftEvidenceV2(evidence)).toBe(true)
    expect(evidenceOfV2(priced(directInput)).rate).toBeNull()
  })

  it('writes and reads a negative adjustment, only in reduced form', () => {
    expect(signedRationalText(rational(-21n, 5000n))).toBe('-21/5000')
    expect(parseSignedRationalText('-21/5000')).toEqual(rational(-21n, 5000n))
    for (const text of ['-0/1', '-42/10000', '21/-5000', '+21/5000', '1/0', ' 1/2', 7]) expect(parseSignedRationalText(text)).toBeNull()
  })
})

describe('bindings by value', () => {
  it('accept bindings that describe the calculation', () => {
    expect(checkBindingsV2(directBindings, priced(directInput))).toEqual([])
    expect(checkBindingsV2(convertedBindings(), priced(convertedInput()))).toEqual([])
    expect(checkBindingsV2(convertedBindings('official', 500), priced(convertedInput(500)))).toEqual([])
  })

  it('refuse any disagreement, and a digest is never built over it', () => {
    const direct = priced(directInput)
    const converted = priced(convertedInput())
    const cases: [DraftBindingsV2, CalculatedPriceV2, string][] = [
      [{ ...directBindings, quote: { ...directBindings.quote, amountPerGram: '76.5001' } }, direct, 'quote_mismatch'],
      [{ ...directBindings, quote: { ...directBindings.quote, currency: 'EUR' } }, direct, 'quote_mismatch'],
      [{ ...directBindings, quote: { ...directBindings.quote, quoteId: 0 } }, direct, 'invalid_id'],
      [{ ...directBindings, profile: convertedBindings().profile }, direct, 'profile_not_allowed'],
      [{ ...directBindings, rateEntry: convertedBindings().rateEntry }, direct, 'rate_entry_not_allowed'],
      [{ ...convertedBindings(), profile: null }, converted, 'profile_required'],
      [{ ...convertedBindings(), rateEntry: null }, converted, 'rate_entry_required'],
      [{ ...convertedBindings(), profile: { profileId: 4, kind: 'bank' as never, label: 'x' } }, converted, 'invalid_profile'],
      [{ ...convertedBindings(), profile: { profileId: 4, kind: 'custom', label: ' padded ' } }, converted, 'invalid_profile'],
      [{ ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, rate: '150' } }, converted, 'rate_entry_mismatch'],
      [{ ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, base: 'DZD', quote: 'EUR' } }, converted, 'rate_entry_mismatch'],
      [{ ...convertedBindings(), storeRules: { kind: 'revision', revisionId: 1, revision: 1, increment: 5 } }, converted, 'store_rules_mismatch'],
      [{ ...convertedBindings(), storeRules: { kind: 'none', increment: 5 as 1 } }, priced(convertedInput(5)), 'store_rules_mismatch'],
    ]
    for (const [bindings, price, problem] of cases) {
      expect(checkBindingsV2(bindings, price)).toContain(problem)
      expect(() => calculationDigestTextV2(bindings, price)).toThrow(RangeError)
    }
  })

  it('check profile labels as stored: NFC, trimmed, at most 256 code units, no control or format character', () => {
    expect(isStoredProfileLabel('Banque fictive')).toBe(true)
    expect(isStoredProfileLabel('é'.normalize('NFC'))).toBe(true)
    for (const label of ['', ' x', 'x ', 'é', 'a​b', 'a\u0007b', 'x'.repeat(257), 5]) expect(isStoredProfileLabel(label)).toBe(false)
  })
})

describe('digest (its pure part)', () => {
  it('is deterministic canonical JSON with the engine id first in meaning', () => {
    const price = priced(convertedInput())
    const text = calculationDigestTextV2(convertedBindings(), price)
    expect(text).toBe(calculationDigestTextV2(convertedBindings(), priced(convertedInput())))
    expect(JSON.parse(text)).toMatchObject({ engine: R29_ENGINE_ID, result: { netMinor: '3720000', taxMinor: '706800', grossMinor: '4426800', belowValuationBasis: false } })
    expect(sha256(text)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes when any binding, input or rule field changes', () => {
    const base = calculationDigestTextV2(convertedBindings(), priced(convertedInput()))
    const variants: string[] = [
      calculationDigestTextV2({ ...convertedBindings(), quote: { ...convertedBindings().quote, quoteId: 13 } }, priced(convertedInput())),
      calculationDigestTextV2({ ...convertedBindings(), quote: { ...convertedBindings().quote, revision: 2 } }, priced(convertedInput())),
      calculationDigestTextV2({ ...convertedBindings(), profile: { ...convertedBindings().profile!, profileId: 5 } }, priced(convertedInput())),
      calculationDigestTextV2({ ...convertedBindings(), profile: { ...convertedBindings().profile!, label: 'Autre profil fictif' } }, priced(convertedInput())),
      calculationDigestTextV2({ ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, rateEntryId: 10 } }, priced(convertedInput())),
      calculationDigestTextV2({ ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, revision: 3 } }, priced(convertedInput())),
      calculationDigestTextV2(convertedBindings('market', 5), priced(convertedInput(5))),
      calculationDigestTextV2({ ...convertedBindings('market', 5), storeRules: { kind: 'revision', revisionId: 2, revision: 2, increment: 5 } }, priced(convertedInput(5))),
      calculationDigestTextV2(
        { ...convertedBindings(), quote: { ...convertedBindings().quote, amountPerGram: '100.0001' } },
        priced({ ...convertedInput(), gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '100.0001' }, rate: { base: 'EUR', quote: 'DZD', rate: '150' } } }),
      ),
      calculationDigestTextV2(
        { ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, rate: '150.0000000001' } },
        priced({ ...convertedInput(), gold: { mode: 'converted', quote: { karat: 18, currency: 'EUR', amountPerGram: '100' }, rate: { base: 'EUR', quote: 'DZD', rate: '150.0000000001' } } }),
      ),
      calculationDigestTextV2(convertedBindings(), priced({ ...convertedInput(), netWeightGrams: '2.001' })),
      calculationDigestTextV2(convertedBindings(), priced({ ...convertedInput(), tax: { mode: 'inclusive', ratePercent: '19' } })),
    ]
    const digests = new Set([base, ...variants].map(sha256))
    expect(digests.size).toBe(variants.length + 1)
  })

  it('differs from engine v1’s digest for the same amounts (direct USD, k = 1)', () => {
    const v1 = calculatePrice({
      pricingCurrency: 'USD', karat: 18, netWeightGrams: '4.2', goldQuote: { karat: 18, currency: 'USD', usdPerGram: '76.5' },
      making: { kind: 'fixed', amountUsd: '50' }, charges: [{ ...charge, amountUsd: '30' }],
      method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '5.5' },
    })
    if (!v1.ok) throw new Error('fixture')
    const v2 = priced(directInput)
    expect(v2.grossMinor).toBe(v1.value.grossMinor)
    const v1Text = calculationDigestText({ quoteId: 7, karat: 18, revision: 3, usdPerGram: '76.5000' }, v1.value)
    expect(sha256(calculationDigestTextV2(directBindings, v2))).not.toBe(sha256(v1Text))
  })
})

describe('stored rounding rules are checked against the registry', () => {
  const evidence = evidenceOfV2(priced(convertedInput()))
  const withRule = (rule: unknown) => ({ ...evidence, rule })

  it('accepts the registry exponent and increments from 1 up to maxIncrementFor(currency), inclusive', () => {
    expect(isCalculatedDraftEvidenceV2(evidence)).toBe(true)
    const atCeiling = evidenceOfV2(priced(convertedInput(1_000_000)))
    expect(atCeiling.rule).toEqual({ currency: 'DZD', exponent: 2, mode: 'half-up', increment: 1_000_000 })
    expect(readDraftEvidence(atCeiling)).toEqual({ ok: true, engine: 'v2', evidence: atCeiling })
  })

  it('makes evidence unreadable when the stored exponent differs from the registry’s, without repairing it', () => {
    for (const exponent of [3, 0, 1, '2', 2.5, null]) {
      const stored = withRule({ ...evidence.rule, exponent })
      expect(isCalculatedDraftEvidenceV2(stored), String(exponent)).toBe(false)
      expect(readDraftEvidence(stored)).toEqual({ ok: false, reason: 'unreadable' })
      expect(stored.rule).toEqual({ ...evidence.rule, exponent }) // left as stored
    }
  })

  it('makes evidence unreadable when the increment is outside 1 … maxIncrementFor(currency) or not a safe integer', () => {
    for (const increment of [1_000_001, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5', 5n, null]) {
      expect(readDraftEvidence(withRule({ ...evidence.rule, increment })), String(increment)).toEqual({ ok: false, reason: 'unreadable' })
    }
  })

  it('makes evidence unreadable for a malformed rule', () => {
    const withoutIncrement = Object.fromEntries(Object.entries(evidence.rule).filter(([key]) => key !== 'increment'))
    for (const rule of [
      withoutIncrement,
      { ...evidence.rule, extra: true },
      { ...evidence.rule, mode: 'half-even' },
      { ...evidence.rule, currency: 'GBP' },
      { ...evidence.rule, currency: 'dzd' },
      Object.assign(Object.create({ inherited: 1 }) as object, evidence.rule),
      null, [], 'DZD', 2,
    ]) expect(readDraftEvidence(withRule(rule))).toEqual({ ok: false, reason: 'unreadable' })
  })
})

describe('store rules accept only the supported variants', () => {
  const direct = priced(directInput)
  const withIncrement = priced(convertedInput(5))
  const storeRules = (value: unknown): DraftBindingsV2 => ({ ...directBindings, storeRules: value as DraftBindingsV2['storeRules'] })

  it('accept « none » with k = 1 and « revision » with valid ids and the calculation’s k', () => {
    expect(checkBindingsV2(storeRules({ kind: 'none', increment: 1 }), direct)).toEqual([])
    expect(checkBindingsV2(storeRules({ kind: 'revision', revisionId: 3, revision: 2, increment: 1 }), direct)).toEqual([])
    expect(checkBindingsV2(convertedBindings('custom', 5), withIncrement)).toEqual([])
  })

  it('refuse unknown kinds, missing or extra fields and malformed increments, and no digest is built over them', () => {
    const cases: [unknown, string][] = [
      [{ kind: 'other', increment: 1 }, 'invalid_store_rules'],
      [{ increment: 1 }, 'invalid_store_rules'],
      [{ kind: 'none' }, 'invalid_store_rules'],
      [{ kind: 'none', increment: 1, revision: 1 }, 'invalid_store_rules'],
      [{ kind: 'none', increment: '1' }, 'invalid_store_rules'],
      [{ kind: 'none', increment: 1n }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 1, revision: 1 }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 1, revision: 1, increment: 1, note: 'x' }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 1, revision: 1, increment: '1' }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 1, revision: 1, increment: 1.5 }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 1, revision: 1, increment: 0 }, 'invalid_store_rules'],
      [{ kind: 'revision', revisionId: 0, revision: 1, increment: 1 }, 'invalid_id'],
      [{ kind: 'revision', revisionId: 1, revision: '1', increment: 1 }, 'invalid_id'],
      [{ kind: 'revision', revisionId: 1, revision: 1, increment: 5 }, 'store_rules_mismatch'],
      [null, 'invalid_store_rules'],
      [undefined, 'invalid_store_rules'],
      [[], 'invalid_store_rules'],
      ['none', 'invalid_store_rules'],
    ]
    for (const [value, problem] of cases) {
      const bindings = storeRules(value)
      const label = JSON.stringify(value, (_key, part: unknown) => (typeof part === 'bigint' ? `${part}n` : part)) ?? String(value)
      expect(checkBindingsV2(bindings, direct), label).toContain(problem)
      expect(() => calculationDigestTextV2(bindings, direct)).toThrow(RangeError)
    }
  })

  it('refuse unexpected or missing fields anywhere in the bindings, without throwing on malformed runtime values', () => {
    const converted = priced(convertedInput())
    const withoutStoreRules = Object.fromEntries(Object.entries(directBindings).filter(([key]) => key !== 'storeRules'))
    const cases: [unknown, CalculatedPriceV2][] = [
      [null, direct],
      ['bindings', direct],
      [{ ...directBindings, extra: true }, direct],
      [withoutStoreRules, direct],
      [{ ...directBindings, quote: { ...directBindings.quote, note: 'x' } }, direct],
      [{ ...directBindings, quote: null }, direct],
      [{ ...convertedBindings(), profile: { ...convertedBindings().profile!, extra: 1 } }, converted],
      [{ ...convertedBindings(), rateEntry: { ...convertedBindings().rateEntry!, inverse: '0.0066666667' } }, converted],
      [{ ...convertedBindings(), rateEntry: 'EUR→DZD' }, converted],
    ]
    for (const [value, price] of cases) {
      const bindings = value as DraftBindingsV2
      expect(() => checkBindingsV2(bindings, price)).not.toThrow()
      expect(checkBindingsV2(bindings, price)).toContain('invalid_shape')
      expect(() => calculationDigestTextV2(bindings, price)).toThrow(RangeError)
    }
  })
})

describe('profile kinds are descriptive only', () => {
  it('change the digest, never an amount', () => {
    // The engine has no profile-kind input at all; the same calculation is bound to each kind in turn.
    const price = priced(convertedInput())
    const texts = PROFILE_KINDS.map((kind) => calculationDigestTextV2(convertedBindings(kind), price))
    expect(new Set(texts.map(sha256)).size).toBe(4)
    for (const text of texts) {
      expect((JSON.parse(text) as { result: unknown }).result).toEqual({ netMinor: '3720000', taxMinor: '706800', grossMinor: '4426800', belowValuationBasis: false })
    }
    expect(PROFILE_KINDS).toEqual(['official', 'supplier', 'market', 'custom'])
  })
})
