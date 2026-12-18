// Statement `calculated-approval-v2` and the shared statement formatting (statement-v2-format.ts).
//
// Every expected text below was checked word for word against the statement's template. Each variant pins its exact
// text and the SHA-256 of that text (the digest the approval stores: the SHA-256 hex of the UTF-8 text, as v1's
// `calculationDigest` computes it). All values are fictional.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { REGISTRY_CURRENCY_CODES, type RegistryCurrency } from '@/domain/currency-registry'
import type { DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { formatMoney } from '@/domain/money'
import { formatAmountPerGram, formatExchangeRate } from '@/domain/pricing-text'
import {
  APPROVAL_STALE_REASONS,
  APPROVAL_STATEMENT_VERSION,
  approvalOutcome,
  approvalStatement,
  approvalStatementText,
  sellingFactsText,
  statementUsd,
  type SellingFacts,
} from './calculated-price-approval-contract'
import {
  APPROVAL_STALE_REASONS_ADDED_V2,
  APPROVAL_STALE_REASONS_V2,
  APPROVAL_STATEMENT_VERSION_V2,
  approvalOutcomeV2,
  approvalStatementTextV2,
  approvalStatementV2,
  type ApprovalStatementValuesV2,
} from './calculated-price-approval-contract-v2'
import {
  StatementV2ValueError,
  sellingFactsTextV2,
  statementAmount,
  statementAmountPerGram,
  statementCurrencyDisplay,
  statementIncrement,
  statementProfileKind,
  statementRateText,
  statementUnit,
} from './statement-v2-format'

const ROOT = join(__dirname, '..', '..', '..')
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const DIGEST = '0123456789abcdef'.repeat(4)

const unpublished: SellingFacts = { status: 'draft', pricingMethod: 'fixed', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: null }
const quoteEur = { quoteId: 3, karat: 18, currency: 'EUR', revision: 1, amountPerGram: '100.0000' } as const
const rateEurDzd = { rateEntryId: 2, revision: 1, base: 'EUR', quote: 'DZD', rate: '150.0000000000', direction: 'reference_to_selling' } as const

/** Engine v2's converted DZD vector with k = 10 000 minor units (`calculated-pricing-v2.test.ts`), selling unpublished. */
const example: ApprovalStatementValuesV2 = {
  sellingCurrency: 'DZD', grossMinor: '4430000', netMinor: '3722689', taxMinor: '707311', draftRevision: 1, calculationDigest: DIGEST,
  bindings: { quote: quoteEur, profile: { profileId: 1, kind: 'official', label: 'Banque A (fictive)' }, rateEntry: rateEurDzd, storeRules: { kind: 'revision', revisionId: 1, revision: 1, increment: 10000 } },
  taxMode: 'exclusive', taxRatePercent: '19.0000', statedJurisdiction: 'DZ', basisAcknowledgementId: null, selling: unpublished,
}

/** The statement's reference example, typed by hand, with U+00A0 where the formatting rules put it. */
const EXAMPLE_PARAGRAPHS = [
  `J’approuve, pour ce bijou, le prix calculé de 44 300,00 DZD TTC (hors taxe : 37 226,89 DZD ; taxe : 7 073,11 DZD), dans la monnaie de vente DZD, issu de ce brouillon (révision 1) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
  'Prix de l’or : cours de l’or n° 3, karat 18, 100,0000 € par gramme, converti en DZD avec le taux n° 2 de la source de taux « Banque A (fictive) » (type : officiel) : 1 EUR = 150,0000 DZD. Seule la valeur de l’or est convertie ; la façon et les frais sont saisis en DZD.',
  'Arrondi : selon les règles d’arrondi de la boutique (révision 1), le TTC exact est d’abord arrondi au multiple de 100,00 DZD le plus proche (à mi-chemin, vers le haut) ; le hors taxe est ensuite ce TTC arrondi divisé par (1 + taux de taxe), arrondi à 0,01 DZD près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis.',
  'Je confirme pour cette révision le mode de taxe « hors taxe », le taux de 19 % et la juridiction déclarée « DZ ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.',
  'J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs.',
  'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (aucun : bijou non publié). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour DZD change, ainsi que si le taux n° 2 est remplacé ou si la source de taux « Banque A (fictive) » est désactivée ; la publication reste une opération distincte.',
]

/**
 * The same example as printed for review before the statement was implemented: typed separately, line-wrapped as a quote,
 * with ordinary spaces and the digest left as a placeholder. Kept as an independent copy of the expected wording.
 */
const PRINTED_EXAMPLE = `> J’approuve, pour ce bijou, le prix calculé de 44 300,00 DZD TTC (hors taxe : 37 226,89 DZD ; taxe : 7 073,11 DZD),
> dans la monnaie de vente DZD, issu de ce brouillon (révision 1) et de ce calcul (empreinte SHA-256 ‹64 caractères
> hexadécimaux›).
>
> Prix de l’or : cours de l’or n° 3, karat 18, 100,0000 € par gramme, converti en DZD avec le taux n° 2 de la source
> de taux « Banque A (fictive) » (type : officiel) : 1 EUR = 150,0000 DZD. Seule la valeur de l’or est convertie ; la
> façon et les frais sont saisis en DZD.
>
> Arrondi : selon les règles d’arrondi de la boutique (révision 1), le TTC exact est d’abord arrondi au multiple de
> 100,00 DZD le plus proche (à mi-chemin, vers le haut) ; le hors taxe est ensuite ce TTC arrondi divisé par (1 + taux
> de taxe), arrondi à 0,01 DZD près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces
> deux montants arrondis.
>
> Je confirme pour cette révision le mode de taxe « hors taxe », le taux de 19 % et la juridiction déclarée « DZ ».
> Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas
> validée juridiquement.
>
> J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs.
>
> Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (aucun : bijou non publié). Elle
> devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique
> change ou si le palier d’arrondi de la boutique pour DZD change, ainsi que si le taux n° 2 est remplacé ou si la
> source de taux « Banque A (fictive) » est désactivée ; la publication reste une opération distincte.`

describe('statement calculated-approval-v2: the reference example', () => {
  it('is pinned byte for byte, with the SHA-256 of its text', () => {
    expect(APPROVAL_STATEMENT_VERSION_V2).toBe('calculated-approval-v2')
    expect(APPROVAL_STATEMENT_VERSION_V2).toMatch(/^[a-z0-9][a-z0-9.-]{0,63}$/)
    const paragraphs = approvalStatementV2(example)
    expect(paragraphs).toEqual(EXAMPLE_PARAGRAPHS)
    const text = approvalStatementTextV2(paragraphs)
    expect(text).toBe(EXAMPLE_PARAGRAPHS.join('\n\n'))
    expect(sha256(text)).toBe('ad8725743111c632d7caf9a8711ce0a319ebb699ac3876069975d0dd8c371dbe')
    expect(approvalStatementTextV2).toBe(approvalStatementText)
  })

  it('matches the example printed for review, its line wrapping and U+00A0 aside', () => {
    const quoted = PRINTED_EXAMPLE.split('\n').filter((line) => line.startsWith('>')).map((line) => line.replace(/^> ?/, ''))
    const printed = quoted.join('\n').split(/\n\n/).map((paragraph) => paragraph.replace(/\n/g, ' ').replace('‹64 caractères hexadécimaux›', DIGEST))
    expect(printed).toHaveLength(6)
    expect(approvalStatementV2(example).map((paragraph) => paragraph.replace(/ /g, ' '))).toEqual(printed)
  })

  it('uses U+00A0 only in digit groups and before a currency, and U+2019 for every apostrophe', () => {
    const text = approvalStatementTextV2(approvalStatementV2(example))
    expect(text).not.toContain('\'')
    expect(text).not.toContain(' ')
    for (const match of text.matchAll(/ /g)) {
      const at = match.index ?? -1
      const after = text.slice(at + 1)
      expect(/[0-9]/.test(text[at - 1]) && (/^[0-9]{3}/.test(after) || /^(DZD|EUR|€)/.test(after)), text.slice(at - 8, at + 8)).toBe(true)
    }
  })
})

// ---- One pinned text and digest per variant (direct / converted × none / k = 1 / k > 1) ----------------------------

const converted = (overrides: Partial<ApprovalStatementValuesV2>, bindings: Partial<DraftBindingsV2> = {}): ApprovalStatementValuesV2 => ({
  ...example, ...overrides, bindings: { ...example.bindings, ...bindings },
})

const VARIANTS: readonly { name: string; values: ApprovalStatementValuesV2; paragraphs: readonly string[]; digest: string }[] = [
  {
    name: 'converted, no store rules (DZD from EUR, supplier source, fixed DZD price on sale)',
    values: converted(
      { grossMinor: '4426800', netMinor: '3720000', taxMinor: '706800', draftRevision: 2, selling: { status: 'published', pricingMethod: 'fixed', priceMinor: 4400000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'DZD' } },
      { profile: { profileId: 4, kind: 'supplier', label: 'Fournisseur B (fictif)' }, rateEntry: { ...rateEurDzd, rateEntryId: 6 }, storeRules: { kind: 'none', increment: 1 } },
    ),
    paragraphs: [
      `J’approuve, pour ce bijou, le prix calculé de 44 268,00 DZD TTC (hors taxe : 37 200,00 DZD ; taxe : 7 068,00 DZD), dans la monnaie de vente DZD, issu de ce brouillon (révision 2) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
      'Prix de l’or : cours de l’or n° 3, karat 18, 100,0000 € par gramme, converti en DZD avec le taux n° 6 de la source de taux « Fournisseur B (fictif) » (type : fournisseur) : 1 EUR = 150,0000 DZD. Seule la valeur de l’or est convertie ; la façon et les frais sont saisis en DZD.',
      'Arrondi : le hors taxe exact et le TTC exact sont arrondis chacun une seule fois, séparément, à 0,01 DZD près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis. Aucune règle d’arrondi de la boutique n’est enregistrée.',
      EXAMPLE_PARAGRAPHS[3],
      EXAMPLE_PARAGRAPHS[4],
      'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (44 000,00 DZD, prix fixe). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour DZD change, ainsi que si le taux n° 6 est remplacé ou si la source de taux « Fournisseur B (fictif) » est désactivée ; la publication reste une opération distincte.',
    ],
    digest: '4a4a0e95fd9970d8c75e86cbe05e4f4dd3a0664157173b436ef6e06e339fb5eb',
  },
  {
    name: 'converted, store rules with k = 1 (EUR from USD, custom source, tax included, acknowledgement, custom price on sale)',
    values: converted(
      {
        sellingCurrency: 'EUR', grossMinor: '123456', netMinor: '103744', taxMinor: '19712', draftRevision: 3, taxMode: 'inclusive', statedJurisdiction: 'FR', basisAcknowledgementId: 5,
        selling: { status: 'published', pricingMethod: 'custom', priceMinor: 100000, customPriceMinor: 120050, calculatedPriceMinor: null, currency: 'EUR' },
      },
      {
        quote: { quoteId: 8, karat: 22, currency: 'USD', revision: 2, amountPerGram: '61.2500' },
        profile: { profileId: 5, kind: 'custom', label: 'Taux maison (fictif)' },
        rateEntry: { rateEntryId: 9, revision: 3, base: 'USD', quote: 'EUR', rate: '0.9234500000', direction: 'reference_to_selling' },
        storeRules: { kind: 'revision', revisionId: 2, revision: 2, increment: 1 },
      },
    ),
    paragraphs: [
      `J’approuve, pour ce bijou, le prix calculé de 1 234,56 € TTC (hors taxe : 1 037,44 € ; taxe : 197,12 €), dans la monnaie de vente EUR, issu de ce brouillon (révision 3) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
      'Prix de l’or : cours de l’or n° 8, karat 22, 61,2500 $US par gramme, converti en EUR avec le taux n° 9 de la source de taux « Taux maison (fictif) » (type : personnalisé) : 1 USD = 0,92345 EUR. Seule la valeur de l’or est convertie ; la façon et les frais sont saisis en EUR.',
      'Arrondi : le hors taxe exact et le TTC exact sont arrondis chacun une seule fois, séparément, à 0,01 € près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis. Les règles d’arrondi de la boutique (révision 2) ne fixent aucun palier pour EUR.',
      'Je confirme pour cette révision le mode de taxe « taxe comprise », le taux de 19 % et la juridiction déclarée « FR ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.',
      'J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs. L’accusé de réception n° 5 du prix inférieur à la base de valorisation s’applique à ce calcul.',
      'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (1 200,50 €, prix personnalisé). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour EUR change, ainsi que si le taux n° 9 est remplacé ou si la source de taux « Taux maison (fictif) » est désactivée ; la publication reste une opération distincte.',
    ],
    digest: '613c6f72ba00dcfaef1d7ea192f111fccbfe6b0a35ad2ae3380949766053257f',
  },
  {
    name: 'direct, no store rules (USD, tax included at 5.5 %, calculated price on sale)',
    values: {
      sellingCurrency: 'USD', grossMinor: '1234567', netMinor: '1170206', taxMinor: '64361', draftRevision: 4, calculationDigest: DIGEST,
      bindings: { quote: { quoteId: 10, karat: 24, currency: 'USD', revision: 4, amountPerGram: '100000.0000' }, profile: null, rateEntry: null, storeRules: { kind: 'none', increment: 1 } },
      taxMode: 'inclusive', taxRatePercent: '5.5000', statedJurisdiction: 'US', basisAcknowledgementId: null,
      selling: { status: 'published', pricingMethod: 'calculated', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: 150000, currency: 'USD' },
    },
    paragraphs: [
      `J’approuve, pour ce bijou, le prix calculé de 12 345,67 $US TTC (hors taxe : 11 702,06 $US ; taxe : 643,61 $US), dans la monnaie de vente USD, issu de ce brouillon (révision 4) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
      'Prix de l’or : cours de l’or n° 10, karat 24, 100 000,0000 $US par gramme, saisi directement dans la monnaie de vente ; aucun taux de change n’est utilisé.',
      'Arrondi : le hors taxe exact et le TTC exact sont arrondis chacun une seule fois, séparément, à 0,01 $US près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis. Aucune règle d’arrondi de la boutique n’est enregistrée.',
      'Je confirme pour cette révision le mode de taxe « taxe comprise », le taux de 5,5 % et la juridiction déclarée « US ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.',
      'J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs.',
      'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (1 500,00 $US, prix calculé). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour USD change ; la publication reste une opération distincte.',
    ],
    digest: 'eba7e55b999be69099caa8a8d125b8ef6835560cf99bdcffb0696a6dca09eb1c',
  },
  {
    name: 'direct, store rules with k = 1 (AED, tax 0 %, a price on sale that cannot be read)',
    values: {
      sellingCurrency: 'AED', grossMinor: '5', netMinor: '5', taxMinor: '0', draftRevision: 5, calculationDigest: DIGEST,
      bindings: { quote: { quoteId: 11, karat: 21, currency: 'AED', revision: 1, amountPerGram: '220.5000' }, profile: null, rateEntry: null, storeRules: { kind: 'revision', revisionId: 3, revision: 4, increment: 1 } },
      taxMode: 'exclusive', taxRatePercent: '0.0000', statedJurisdiction: 'AE', basisAcknowledgementId: null,
      selling: { status: 'published', pricingMethod: 'fixed', priceMinor: null, customPriceMinor: null, calculatedPriceMinor: null, currency: 'AED' },
    },
    paragraphs: [
      `J’approuve, pour ce bijou, le prix calculé de 0,05 AED TTC (hors taxe : 0,05 AED ; taxe : 0,00 AED), dans la monnaie de vente AED, issu de ce brouillon (révision 5) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
      'Prix de l’or : cours de l’or n° 11, karat 21, 220,5000 AED par gramme, saisi directement dans la monnaie de vente ; aucun taux de change n’est utilisé.',
      'Arrondi : le hors taxe exact et le TTC exact sont arrondis chacun une seule fois, séparément, à 0,01 AED près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis. Les règles d’arrondi de la boutique (révision 4) ne fixent aucun palier pour AED.',
      'Je confirme pour cette révision le mode de taxe « hors taxe », le taux de 0 % et la juridiction déclarée « AE ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.',
      'J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs.',
      'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (aucun prix de vente lisible). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour AED change ; la publication reste une opération distincte.',
    ],
    digest: '78486b64044c9680e8ae43a342a80b7610401ea5142c2233c0302b626d50edef',
  },
  {
    name: 'direct, store rules with k > 1 (EUR, k = 500, acknowledgement, fixed price on sale)',
    values: {
      sellingCurrency: 'EUR', grossMinor: '250000', netMinor: '210084', taxMinor: '39916', draftRevision: 6, calculationDigest: DIGEST,
      bindings: { quote: { quoteId: 12, karat: 18, currency: 'EUR', revision: 2, amountPerGram: '58.1234' }, profile: null, rateEntry: null, storeRules: { kind: 'revision', revisionId: 4, revision: 5, increment: 500 } },
      taxMode: 'exclusive', taxRatePercent: '19.0000', statedJurisdiction: 'FR', basisAcknowledgementId: 7,
      selling: { status: 'published', pricingMethod: 'fixed', priceMinor: 250000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'EUR' },
    },
    paragraphs: [
      `J’approuve, pour ce bijou, le prix calculé de 2 500,00 € TTC (hors taxe : 2 100,84 € ; taxe : 399,16 €), dans la monnaie de vente EUR, issu de ce brouillon (révision 6) et de ce calcul (empreinte SHA-256 ${DIGEST}).`,
      'Prix de l’or : cours de l’or n° 12, karat 18, 58,1234 € par gramme, saisi directement dans la monnaie de vente ; aucun taux de change n’est utilisé.',
      'Arrondi : selon les règles d’arrondi de la boutique (révision 5), le TTC exact est d’abord arrondi au multiple de 5,00 € le plus proche (à mi-chemin, vers le haut) ; le hors taxe est ensuite ce TTC arrondi divisé par (1 + taux de taxe), arrondi à 0,01 € près (au plus proche ; à mi-chemin, vers le haut) ; la taxe est la différence entre ces deux montants arrondis.',
      'Je confirme pour cette révision le mode de taxe « hors taxe », le taux de 19 % et la juridiction déclarée « FR ». Cette confirmation est ma déclaration ; elle n’est pas une validation juridique, et la taxe de ce calcul n’est pas validée juridiquement.',
      'J’ai examiné les examens de chevauchement liés à cette révision et leurs références de justificatifs. L’accusé de réception n° 7 du prix inférieur à la base de valorisation s’applique à ce calcul.',
      'Cette approbation ne publie aucun prix et ne modifie pas le prix de vente actuel (2 500,00 €, prix fixe). Elle devient périmée si la révision, le cours de l’or, un examen ou le prix de vente change, si la monnaie de la boutique change ou si le palier d’arrondi de la boutique pour EUR change ; la publication reste une opération distincte.',
    ],
    digest: '570f6edcb278ec08859020891317954841dde2304eb42d07719e84734f52ad93',
  },
]

describe('statement calculated-approval-v2: every variant pinned', () => {
  it('pins the converted, k > 1 variant through the reference example', () => {
    expect(example.bindings.rateEntry).not.toBeNull()
    expect(example.bindings.storeRules).toMatchObject({ kind: 'revision', increment: 10000 })
  })

  for (const variant of VARIANTS) {
    it(`pins ${variant.name}`, () => {
      const paragraphs = approvalStatementV2(variant.values)
      expect(paragraphs).toEqual(variant.paragraphs)
      expect(sha256(approvalStatementTextV2(paragraphs))).toBe(variant.digest)
    })
  }

  it('covers direct and converted × none, k = 1 and k > 1, each selling kind, and both acknowledgement forms', () => {
    const all = [example, ...VARIANTS.map((variant) => variant.values)]
    const modes = new Set(all.map((values) => `${values.bindings.rateEntry ? 'converted' : 'direct'}:${values.bindings.storeRules.kind === 'none' ? 'none' : values.bindings.storeRules.increment === 1 ? 'k=1' : 'k>1'}`))
    expect([...modes].sort()).toEqual(['converted:k=1', 'converted:k>1', 'converted:none', 'direct:k=1', 'direct:k>1', 'direct:none'])
    expect(new Set(all.map((values) => sellingFactsTextV2(values.selling).replace(/^.*, /, '')))).toEqual(
      new Set(['aucun : bijou non publié', 'prix fixe', 'prix personnalisé', 'prix calculé', 'aucun prix de vente lisible']),
    )
    expect(new Set(all.map((values) => values.basisAcknowledgementId === null))).toEqual(new Set([true, false]))
    expect(new Set(all.map((values) => values.sellingCurrency))).toEqual(new Set(REGISTRY_CURRENCY_CODES))
  })

  it('prints USD amounts exactly as v1’s statementUsd', () => {
    const usd = VARIANTS[2]
    const first = approvalStatementV2(usd.values)[0]
    for (const minor of [usd.values.grossMinor, usd.values.netMinor, usd.values.taxMinor]) expect(first).toContain(statementUsd(minor))
    for (const minor of ['0', '1', '5', '99', '100', '123456', '1234567', '123456789', '100000000000']) {
      expect(statementAmount(minor, 'USD')).toBe(statementUsd(minor))
    }
    const selling = usd.values.selling
    expect(sellingFactsTextV2(selling)).toBe(sellingFactsText(selling))
  })

  it('keeps v1’s {selling} words, and differs from v1 only in the EUR display (v1 printed EUR, v2 prints €)', () => {
    const facts = (currency: SellingFacts['currency'], method: SellingFacts['pricingMethod'] = 'fixed'): SellingFacts => ({
      status: 'published', pricingMethod: method, priceMinor: 250000, customPriceMinor: 120050, calculatedPriceMinor: 99, currency,
    })
    for (const method of ['fixed', 'custom', 'calculated'] as const) {
      expect(sellingFactsTextV2(facts('USD', method))).toBe(sellingFactsText(facts('USD', method)))
      expect(sellingFactsTextV2(facts('AED', method))).toBe(sellingFactsText(facts('AED', method)))
      expect(sellingFactsTextV2(facts('DZD', method))).toBe(sellingFactsText(facts('DZD', method)))
      expect(sellingFactsTextV2(facts('EUR', method))).toBe(sellingFactsText(facts('EUR', method)).replace(' EUR', ' €'))
    }
    expect(sellingFactsTextV2(facts('EUR'))).toBe('2 500,00 €, prix fixe')
    for (const unreadable of [facts(null), { ...facts('EUR'), priceMinor: -1 }, { ...facts('EUR'), priceMinor: 1.5 }, { ...facts('EUR'), currency: 'GBP' as unknown as 'EUR' }]) {
      expect(sellingFactsTextV2(unreadable)).toBe('aucun prix de vente lisible')
    }
    expect(sellingFactsTextV2(unpublished)).toBe(sellingFactsText(unpublished))
    expect(sellingFactsTextV2({ ...facts('EUR'), status: null })).toBe('aucun : bijou non publié')
  })
})

// ---- Equality with the screens' formatters ---------------------------------------------------------------------------

describe('the v2 statement formatting equals the screens’ French formatters wherever both apply', () => {
  it('per-gram amounts: statementAmountPerGram equals formatAmountPerGram(…, fr), every registry currency', () => {
    for (const currency of REGISTRY_CURRENCY_CODES) {
      for (const amount of ['0.0001', '1.0000', '61.2500', '100.0000', '1234.5678', '1000000.0000', '123456789.0100']) {
        expect(statementAmountPerGram(amount, currency), `${amount} ${currency}`).toBe(formatAmountPerGram(amount, currency, 'fr'))
      }
    }
  })

  it('rates: statementRateText equals formatExchangeRate(…, fr) for every pair, four decimals at least, no zero after the fourth', () => {
    const rates = ['150.0000000000', '0.9234500000', '1.0000000001', '0.0000000001', '1234567.1234567890', '3.6725000000', '1000.1000000000']
    for (const base of REGISTRY_CURRENCY_CODES) {
      for (const quote of REGISTRY_CURRENCY_CODES) {
        if (base === quote) continue
        for (const rate of rates) expect(statementRateText(rate, base, quote), `${rate} ${base}/${quote}`).toBe(formatExchangeRate(rate, base, quote, 'fr'))
      }
    }
    expect(statementRateText('150.0000000000', 'EUR', 'DZD')).toBe('1 EUR = 150,0000 DZD')
    expect(statementRateText('0.9234500000', 'USD', 'EUR')).toBe('1 USD = 0,92345 EUR')
    expect(statementRateText('1234567.1234567890', 'EUR', 'DZD')).toBe('1 EUR = 1 234 567,123456789 DZD')
  })

  it('amounts: statementAmount equals formatMoney(…, fr) for every amount formatMoney prints with its decimals', () => {
    // formatMoney leaves out the decimals of a whole amount (« 44 300 AED »); the statement always prints e decimals,
    // so the comparison covers the amounts that are not whole, where both print every decimal.
    for (const currency of REGISTRY_CURRENCY_CODES) {
      for (const minor of [1, 5, 99, 101, 123456, 4430001, 123456789]) {
        expect(statementAmount(String(minor), currency), `${minor} ${currency}`).toBe(formatMoney({ amountMinor: minor, currency }, 'fr'))
      }
    }
  })

  it('names the currencies as the screens do: € and $US, the ISO code for AED and DZD', () => {
    const shown = Object.fromEntries(REGISTRY_CURRENCY_CODES.map((currency) => [currency, statementCurrencyDisplay(currency)]))
    expect(shown).toEqual({ EUR: '€', USD: '$US', AED: 'AED', DZD: 'DZD' })
    for (const currency of REGISTRY_CURRENCY_CODES) {
      expect(formatAmountPerGram('1.0000', currency, 'fr')).toBe(`1,0000 ${statementCurrencyDisplay(currency)}`)
    }
  })

  it('writes {unit}, {k} and {pKind} as the formatting rules fix them', () => {
    expect(statementUnit('DZD')).toBe('0,01 DZD')
    expect(statementUnit('EUR')).toBe('0,01 €')
    expect(statementIncrement(10000, 'DZD')).toBe('100,00 DZD')
    expect(statementIncrement(500, 'EUR')).toBe('5,00 €')
    expect(['official', 'supplier', 'market', 'custom'].map((kind) => statementProfileKind(kind as 'official'))).toEqual(['officiel', 'fournisseur', 'marché', 'personnalisé'])
  })
})

// ---- Fail closed ----------------------------------------------------------------------------------------------------

function refusal(values: ApprovalStatementValuesV2): string | null {
  try {
    approvalStatementV2(values)
    return null
  } catch (error) {
    expect(error).toBeInstanceOf(StatementV2ValueError)
    return (error as StatementV2ValueError).field
  }
}

describe('statement calculated-approval-v2 refuses a value outside its stored form (fail closed)', () => {
  it('refuses unreadable amounts, calculation, tax, jurisdiction and acknowledgement', () => {
    const cases: readonly [Partial<ApprovalStatementValuesV2>, string][] = [
      [{ sellingCurrency: 'GBP' as RegistryCurrency }, 'currency'],
      [{ grossMinor: '4430001' }, 'amounts'],
      [{ grossMinor: '04430000' }, 'amounts'],
      [{ netMinor: '3722689.0' }, 'amounts'],
      [{ taxMinor: '-1' }, 'amounts'],
      [{ grossMinor: '0', netMinor: '0', taxMinor: '0' }, 'amounts'],
      [{ grossMinor: 4430000 as unknown as string }, 'amounts'],
      [{ draftRevision: 0 }, 'draftRevision'],
      [{ draftRevision: 1.5 }, 'draftRevision'],
      [{ calculationDigest: DIGEST.toUpperCase() }, 'calculationDigest'],
      [{ calculationDigest: DIGEST.slice(1) }, 'calculationDigest'],
      [{ taxMode: 'none' as 'exclusive' }, 'tax'],
      [{ taxRatePercent: '19' }, 'tax'],
      [{ taxRatePercent: '19.00000' }, 'tax'],
      [{ taxRatePercent: '100.0001' }, 'tax'],
      [{ statedJurisdiction: 'dz' }, 'jurisdiction'],
      [{ statedJurisdiction: 'DZA' }, 'jurisdiction'],
      [{ basisAcknowledgementId: 0 }, 'acknowledgement'],
    ]
    for (const [overrides, field] of cases) expect(refusal({ ...example, ...overrides }), JSON.stringify(overrides)).toBe(field)
  })

  it('refuses inconsistent bindings: quote, gold mode, rate entry, source and store rules', () => {
    const cases: readonly [Partial<DraftBindingsV2>, string][] = [
      [{ quote: { ...quoteEur, amountPerGram: '100.00' } }, 'quote'],
      [{ quote: { ...quoteEur, amountPerGram: '0.0000' } }, 'quote'],
      [{ quote: { ...quoteEur, karat: 9 as 18 } }, 'quote'],
      [{ quote: { ...quoteEur, quoteId: -3 } }, 'quote'],
      [{ quote: { ...quoteEur, currency: 'DZD' } }, 'rateEntry'],
      [{ rateEntry: { ...rateEurDzd, direction: 'selling_to_reference' as 'reference_to_selling' } }, 'rateEntry'],
      [{ rateEntry: { ...rateEurDzd, base: 'USD' } }, 'rateEntry'],
      [{ rateEntry: { ...rateEurDzd, quote: 'AED' } }, 'rateEntry'],
      [{ rateEntry: { ...rateEurDzd, rate: '150.0000' } }, 'rate'],
      [{ rateEntry: { ...rateEurDzd, rate: '0.0000000000' } }, 'rate'],
      [{ rateEntry: null }, 'goldMode'],
      [{ profile: null }, 'profile'],
      [{ profile: { profileId: 1, kind: 'bank' as 'official', label: 'Banque A (fictive)' } }, 'profile'],
      [{ profile: { profileId: 1, kind: 'official', label: 'Banque\u0000A' } }, 'profile'],
      [{ profile: { profileId: 1, kind: 'official', label: '' } }, 'profile'],
      [{ storeRules: { kind: 'none', increment: 2 as 1 } }, 'storeRules'],
      [{ storeRules: { kind: 'revision', revisionId: 1, revision: 1, increment: 0 } }, 'storeRules'],
      [{ storeRules: { kind: 'revision', revisionId: 1, revision: 1, increment: 1.5 } }, 'storeRules'],
      [{ storeRules: { kind: 'revision', revisionId: 0, revision: 1, increment: 100 } }, 'storeRules'],
      [{ storeRules: { kind: 'revision', revisionId: 1, revision: 1, increment: Number.MAX_SAFE_INTEGER } }, 'storeRules'],
      [{ storeRules: { kind: 'rules' } as unknown as DraftBindingsV2['storeRules'] }, 'storeRules'],
    ]
    for (const [bindings, field] of cases) expect(refusal(converted({}, bindings)), JSON.stringify(bindings)).toBe(field)
    const direct = VARIANTS[4].values
    expect(refusal({ ...direct, bindings: { ...direct.bindings, profile: example.bindings.profile } })).toBe('profile')
    expect(refusal({ ...direct, bindings: null as unknown as DraftBindingsV2 })).toBe('quote')
  })

  it('never echoes the refused value', () => {
    const secret = 'zz-not-a-digest-9f8e7d'
    const error = (() => { try { approvalStatementV2({ ...example, calculationDigest: secret }) } catch (caught) { return caught as Error } })()
    expect(error?.message).toBe('Unreadable statement value (calculationDigest)')
    expect(JSON.stringify({ message: error?.message, field: (error as StatementV2ValueError).field })).not.toContain(secret)
  })
})

// ---- v1 unchanged -----------------------------------------------------------------------------------------------------

describe('statement calculated-approval-v1 is unchanged', () => {
  it('keeps the Git blob of the LF-normalized v1 approval contract', () => {
    const bytes = Buffer.from(readFileSync(join(ROOT, 'src', 'components', 'manager', 'calculated-price-approval-contract.ts'), 'utf8').replace(/\r\n/g, '\n'), 'utf8')
    const blob = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`, 'utf8'), bytes])).digest('hex')
    // Pinned after a comment-only edit of the file (its code tokens are those of blob 72882cb2).
    expect(blob).toBe('c26e15685ffb347c42aea34c600b210d61722a5e')
  })

  it('writes v1’s statement for a fixed vector exactly as before', () => {
    const values = {
      grossMinor: '123456789', netMinor: '112233445', taxMinor: '11223344', draftRevision: 3, calculationDigest: 'c'.repeat(64), quoteId: 12, karat: 18 as const,
      taxMode: 'exclusive' as const, taxRatePercent: '10.0000', statedJurisdiction: 'AE', basisAcknowledgementId: null,
      selling: { status: 'published' as const, pricingMethod: 'fixed' as const, priceMinor: 150000, customPriceMinor: null, calculatedPriceMinor: null, currency: 'USD' as const },
    }
    expect(APPROVAL_STATEMENT_VERSION).toBe('calculated-approval-v1')
    expect(sha256(approvalStatementText(approvalStatement(values)))).toBe('7d145f40b08d7aaca0051d95cc65728a4ba36aa30204658ad1ea27bf4a37c81e')
  })

  it('takes paragraphs 4 and 5 from v1’s paragraphs 2 and 3, word for word', () => {
    for (const values of [example, ...VARIANTS.map((variant) => variant.values)]) {
      const v1 = approvalStatement({
        grossMinor: '1', netMinor: '1', taxMinor: '0', draftRevision: 1, calculationDigest: DIGEST, quoteId: 1, karat: 18, selling: unpublished,
        taxMode: values.taxMode, taxRatePercent: values.taxRatePercent, statedJurisdiction: values.statedJurisdiction, basisAcknowledgementId: values.basisAcknowledgementId,
      })
      expect(approvalStatementV2(values).slice(3, 5)).toEqual(v1.slice(1, 3))
    }
  })
})

// ---- Stale reasons and the route's answers ------------------------------------------------------------------------------

describe('approval stale reasons and answers of engine v2', () => {
  it('lists v1’s reasons in v1’s order, then rate_changed, profile_changed, store_rounding_changed, engine_changed', () => {
    expect(APPROVAL_STALE_REASONS_V2).toEqual([...APPROVAL_STALE_REASONS, 'rate_changed', 'profile_changed', 'store_rounding_changed', 'engine_changed'])
    expect(APPROVAL_STALE_REASONS_ADDED_V2).toEqual(['rate_changed', 'profile_changed', 'store_rounding_changed', 'engine_changed'])
    expect(Object.isFrozen(APPROVAL_STALE_REASONS_V2)).toBe(true)
    expect(Object.isFrozen(APPROVAL_STALE_REASONS_ADDED_V2)).toBe(true)
  })

  it('believes a 409 naming an added reason, and reads every other answer exactly as v1', () => {
    for (const reason of APPROVAL_STALE_REASONS_ADDED_V2) {
      expect(approvalOutcomeV2(409, { status: reason })).toEqual({ status: reason })
      expect(approvalOutcomeV2(200, { status: reason })).toEqual({ status: 'failed' })
      expect(approvalOutcomeV2(422, { status: reason })).toEqual({ status: 'failed' })
    }
    const answers: readonly [number, unknown][] = [
      [200, { status: 'recorded', approvalId: 4 }], [200, { status: 'recorded', approvalId: 0 }], [409, { status: 'quote_changed' }], [409, { status: 'conflict' }],
      [409, { status: 'unknown_reason' }], [422, { status: 'not_approvable' }], [403, { status: 'reauthentication_required' }], [400, null], [404, {}], [500, 'text'],
      [409, null], [409, ['rate_changed']],
    ]
    for (const [status, body] of answers) expect(approvalOutcomeV2(status, body), JSON.stringify([status, body])).toEqual(approvalOutcome(status, body))
  })
})
