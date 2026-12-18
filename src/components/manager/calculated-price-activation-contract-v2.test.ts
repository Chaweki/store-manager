// Statement `calculated-activation-v2`.
//
// Both variants (direct, converted) pin their exact text, checked word for word against the statement's template, and
// the SHA-256 of that text (the digest the activation stores). All values are fictional.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  ACTIVATION_MOVED,
  ACTIVATION_STATEMENT_VERSION,
  activationOutcome,
  activationStatement,
  activationStatementText,
} from './calculated-price-activation-contract'
import { APPROVAL_STALE_REASONS_ADDED_V2 } from './calculated-price-approval-contract-v2'
import {
  ACTIVATION_MOVED_V2,
  ACTIVATION_STATEMENT_VERSION_V2,
  activationOutcomeV2,
  activationStatementTextV2,
  activationStatementV2,
  type ActivationStatementValuesV2,
} from './calculated-price-activation-contract-v2'
import { StatementV2ValueError } from './statement-v2-format'

const ROOT = join(__dirname, '..', '..', '..')
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const DIGEST = '0123456789abcdef'.repeat(4)

const quoteEur = { quoteId: 3, karat: 18, currency: 'EUR', revision: 1, amountPerGram: '100.0000' } as const
const rateEurDzd = { rateEntryId: 2, revision: 1, base: 'EUR', quote: 'DZD', rate: '150.0000000000', direction: 'reference_to_selling' } as const

/** The approval statement's converted DZD reference example, now activated (approval n° 22), on a product never published. */
const convertedValues: ActivationStatementValuesV2 = {
  approvalId: 22, sellingCurrency: 'DZD', grossMinor: '4430000', netMinor: '3722689', taxMinor: '707311', draftRevision: 1, calculationDigest: DIGEST,
  bindings: { quote: quoteEur, rateEntry: rateEurDzd },
  selling: { status: 'draft', pricingMethod: 'fixed', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: null },
}

/** A direct EUR approval (n° 21), on a product with a fixed EUR price on sale. */
const directValues: ActivationStatementValuesV2 = {
  approvalId: 21, sellingCurrency: 'EUR', grossMinor: '250000', netMinor: '210084', taxMinor: '39916', draftRevision: 6, calculationDigest: DIGEST,
  bindings: { quote: { quoteId: 12, karat: 18, currency: 'EUR', revision: 2, amountPerGram: '58.1234' }, rateEntry: null },
  selling: { status: 'published', pricingMethod: 'fixed', priceMinor: 240000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'EUR' },
}

const TAX_PARAGRAPH = 'La taxe de ce calcul n’est pas validée juridiquement ; la vitrine affiche ce montant sans mention de taxe.'

describe('statement calculated-activation-v2: both variants pinned', () => {
  it('pins the version', () => {
    expect(ACTIVATION_STATEMENT_VERSION_V2).toBe('calculated-activation-v2')
    expect(ACTIVATION_STATEMENT_VERSION_V2).toMatch(/^[a-z0-9][a-z0-9.-]{0,63}$/)
    expect(activationStatementTextV2).toBe(activationStatementText)
  })

  it('pins the direct variant byte for byte, with the SHA-256 of its text', () => {
    const paragraphs = activationStatementV2(directValues)
    expect(paragraphs).toEqual([
      `J’active, pour ce bijou, le prix calculé approuvé n° 21 : 2 500,00 €, montant TTC du calcul (hors taxe : 2 100,84 € ; taxe : 399,16 €), dans la monnaie de vente EUR, issu de la révision 6 (empreinte SHA-256 ${DIGEST}, cours de l’or n° 12, karat 18).`,
      'Ce prix devient le prix de vente du brouillon, dans une nouvelle version. Le prix en vente (2 400,00 €, prix fixe) ne change qu’à la publication du bijou, qui vérifiera de nouveau l’approbation, le cours de l’or et le palier d’arrondi de la boutique. Une fois en vente, ce prix ne suit pas le cours de l’or.',
      TAX_PARAGRAPH,
    ])
    expect(sha256(activationStatementTextV2(paragraphs))).toBe('e714b97f8c7c63274b3639ad28ac3facea96061b1b3b5e1da731081386e65d83')
  })

  it('pins the converted variant byte for byte, with the SHA-256 of its text', () => {
    const paragraphs = activationStatementV2(convertedValues)
    expect(paragraphs).toEqual([
      `J’active, pour ce bijou, le prix calculé approuvé n° 22 : 44 300,00 DZD, montant TTC du calcul (hors taxe : 37 226,89 DZD ; taxe : 7 073,11 DZD), dans la monnaie de vente DZD, issu de la révision 1 (empreinte SHA-256 ${DIGEST}, cours de l’or n° 3, karat 18, taux n° 2 : 1 EUR = 150,0000 DZD).`,
      'Ce prix devient le prix de vente du brouillon, dans une nouvelle version. Le prix en vente (aucun : bijou non publié) ne change qu’à la publication du bijou, qui vérifiera de nouveau l’approbation, le cours de l’or, le taux, la source de taux et le palier d’arrondi de la boutique. Une fois en vente, ce prix ne suit ni le cours de l’or ni le taux de change.',
      TAX_PARAGRAPH,
    ])
    expect(sha256(activationStatementTextV2(paragraphs))).toBe('fa68a704022252073e90c6d5d6c5a79b5c6afa85d3178ab6a6b801cfc7c848f9')
  })

  it('takes paragraph 3 from v1’s third paragraph, word for word', () => {
    const v1 = activationStatement({
      approvalId: 1, grossMinor: '1', netMinor: '1', taxMinor: '0', draftRevision: 1, calculationDigest: DIGEST, quoteId: 1, karat: 18,
      selling: convertedValues.selling,
    })
    expect(v1[2]).toBe(TAX_PARAGRAPH)
    expect(activationStatementV2(directValues)[2]).toBe(v1[2])
    expect(activationStatementV2(convertedValues)[2]).toBe(v1[2])
  })
})

describe('statement calculated-activation-v2 refuses a value outside its stored form (fail closed)', () => {
  const field = (values: ActivationStatementValuesV2): string | null => {
    try {
      activationStatementV2(values)
      return null
    } catch (error) {
      expect(error).toBeInstanceOf(StatementV2ValueError)
      return (error as StatementV2ValueError).field
    }
  }

  it('refuses each unreadable value, naming the value and never echoing it', () => {
    const cases: readonly [Partial<ActivationStatementValuesV2>, string][] = [
      [{ approvalId: 0 }, 'approvalId'],
      [{ approvalId: 2 ** 31 }, 'approvalId'],
      [{ sellingCurrency: 'CHF' as 'DZD' }, 'currency'],
      [{ grossMinor: '4430001' }, 'amounts'],
      [{ draftRevision: -1 }, 'draftRevision'],
      [{ calculationDigest: 'f'.repeat(63) }, 'calculationDigest'],
      [{ bindings: null as unknown as ActivationStatementValuesV2['bindings'] }, 'quote'],
      [{ bindings: { quote: quoteEur, rateEntry: null } }, 'goldMode'],
      [{ bindings: { quote: quoteEur, rateEntry: { ...rateEurDzd, quote: 'AED' } } }, 'rateEntry'],
      [{ bindings: { quote: quoteEur, rateEntry: { ...rateEurDzd, rate: '150' } } }, 'rate'],
      [{ bindings: { quote: { ...quoteEur, amountPerGram: '100.00001' }, rateEntry: rateEurDzd } }, 'quote'],
    ]
    for (const [overrides, expected] of cases) expect(field({ ...convertedValues, ...overrides }), JSON.stringify(overrides)).toBe(expected)
    expect(() => activationStatementV2({ ...convertedValues, grossMinor: '9999999-secret' })).toThrow(/^Unreadable statement value \(amounts\)$/)
  })
})

describe('statement calculated-activation-v1 is unchanged', () => {
  it('keeps the Git blob of the LF-normalized v1 activation contract', () => {
    const bytes = Buffer.from(readFileSync(join(ROOT, 'src', 'components', 'manager', 'calculated-price-activation-contract.ts'), 'utf8').replace(/\r\n/g, '\n'), 'utf8')
    const blob = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`, 'utf8'), bytes])).digest('hex')
    // Pinned after a comment-only edit of the file (its code tokens are those of blob a630b248).
    expect(blob).toBe('f5c7476185307f28c9fc690122577187c267f605')
    expect(ACTIVATION_STATEMENT_VERSION).toBe('calculated-activation-v1')
  })
})

describe('activation answers of engine v2 approvals', () => {
  it('lists v1’s moved answers, then the four reasons engine v2 adds', () => {
    expect(ACTIVATION_MOVED_V2).toEqual([...ACTIVATION_MOVED, ...APPROVAL_STALE_REASONS_ADDED_V2])
    expect(Object.isFrozen(ACTIVATION_MOVED_V2)).toBe(true)
  })

  it('believes a 409 naming an added reason, and reads every other answer exactly as v1', () => {
    for (const reason of APPROVAL_STALE_REASONS_ADDED_V2) {
      expect(activationOutcomeV2(409, { status: reason })).toEqual({ status: reason })
      expect(activationOutcomeV2(200, { status: reason })).toEqual({ status: 'failed' })
    }
    const answers: readonly [number, unknown][] = [
      [200, { status: 'activated', activationId: 9 }], [200, { status: 'activated', activationId: '9' }], ...ACTIVATION_MOVED.map((status) => [409, { status }] as [number, unknown]),
      [409, { status: 'unknown_reason' }], [422, { status: 'not_activatable' }], [403, { status: 'reauthentication_required' }], [400, {}], [404, null], [502, 'x'],
    ]
    for (const [status, body] of answers) expect(activationOutcomeV2(status, body), JSON.stringify([status, body])).toEqual(activationOutcome(status, body))
  })
})
