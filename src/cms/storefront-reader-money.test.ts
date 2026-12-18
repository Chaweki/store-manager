// The public reader reads the three money columns as `numeric::text` and parses them
// exactly (`readStoredMinorText`), never as `float8`. A mocked read gives catalog.ts the same Money for the demo
// amounts as the former `float8` path did. The database itself is exercised by tests/integration/v3-storefront.test.ts.
import { describe, expect, it, vi } from 'vitest'

import { activePriceMinor } from '@/domain/active-price'

import { readPublicCatalog, readStoredMinorText } from './storefront-reader'

vi.mock('../server/modules/store/settings', () => ({
  readPublicStoreSettingsNative: async () => ({ revision: 1, nameFr: 'Boutique fictive', nameAr: 'متجر خيالي', enquiryEmail: null, whatsapp: null, appointmentUrl: null }),
}))

const MONEY_COLUMNS = ['price_minor', 'custom_price_minor', 'calculated_price_minor'] as const
const MONEY_FIELDS = ['priceMinor', 'customPriceMinor', 'calculatedPriceMinor'] as const

/** A demonstration catalogue's fixed prices (380 + ((i × 7919) mod 61) × 95 units, i = 0…35). */
const DEMO_FIXED = Array.from({ length: 36 }, (_, i) => (380 + ((i * 7919) % 61) * 95) * 100)
/** Bague Solène's activated calculated price, the integration suite's amounts, the representation bound. */
const OTHER_AMOUNTS = [50_805, 120_050, 99_000, 130_000, 290_000, 1, Number.MAX_SAFE_INTEGER]

describe('readStoredMinorText (an invalid stored amount is treated as missing)', () => {
  it('reads a whole number from 1 to 2^53 − 1 as PostgreSQL prints it', () => {
    expect(readStoredMinorText('50805')).toBe(50_805)
    expect(readStoredMinorText('1')).toBe(1)
    expect(readStoredMinorText('290000')).toBe(290_000)
    expect(readStoredMinorText('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
    // An unconstrained numeric keeps the scale it was written with; a zero-only fraction is the same whole number.
    expect(readStoredMinorText('50805.00')).toBe(50_805)
    expect(readStoredMinorText('50805.0')).toBe(50_805)
    expect(readStoredMinorText('9007199254740991.000')).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('returns null for anything else, numbers included', () => {
    for (const value of ['9007199254740992', '10000000000000000', '99999999999999999999', '0', '0.00', '-1', '-50805', '1.5', '50805.01', '50805.',
      '.5', '1e3', '1E3', ' 1', '1 ', '+1', '050805', '0x10', '١٢٣', '50 805', '50,805', 'NaN', 'Infinity', '']) {
      expect(readStoredMinorText(value), JSON.stringify(value)).toBeNull()
    }
    for (const value of [null, undefined, 50_805, 0, 1.5, Number.NaN, 50_805n, true, {}, ['50805']]) {
      expect(readStoredMinorText(value), String(value)).toBeNull()
    }
  })
})

/** A storefront connection that answers each of the reader's statements, and records them. */
function mockedConnection(products: Record<string, unknown>[]) {
  const statements: string[] = []
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    statements.push(sql)
    // The reader pages by LIMIT 100 OFFSET n (its last parameter): the first page holds every row.
    if (sql.includes('FROM public.jewelry_products p')) return { rows: params[params.length - 1] === 0 ? products : [] }
    if (sql.includes('FROM public.store_currency')) return { rows: [{ currency: 'EUR' }] }
    return { rows: [] }
  })
  return { db: { query } as never, statements }
}

function productRow(id: number, money: Record<(typeof MONEY_FIELDS)[number], unknown>, pricing: Record<string, unknown> = {}) {
  return { id, slug: `piece-${id}`, stableId: `DEMO-CMS-${id}`, collection: 1, scene: 1, sceneOrder: id, primaryMedia: id, currency: 'EUR', pricingMethod: 'fixed', customPriceReason: null, calculatedActivation: null, _status: 'published',
    fr_name: 'Pièce fictive', fr_description: 'Texte fictif.', ar_name: 'قطعة خيالية', ar_description: 'نص خيالي.', image_media: id, alt_fr: 'Photo', alt_ar: 'صورة', ...money, ...pricing }
}

/** What the former `float8` read gave: node-postgres parses a float8 text with parseFloat. */
const float8 = (text: string | null) => (text === null ? null : Number.parseFloat(text))

describe('readPublicCatalog reads money exactly', () => {
  it('casts the three money columns to text, and none of them to float8', async () => {
    const { db, statements } = mockedConnection([])
    await readPublicCatalog(db)
    const products = statements.find((sql) => sql.includes('FROM public.jewelry_products p'))!
    for (const column of MONEY_COLUMNS) expect(products, column).toMatch(new RegExp(`\\bp\\.${column}::pg_catalog\\.text AS "`))
    for (const sql of statements) expect(sql).not.toMatch(/\b(price_minor|custom_price_minor|calculated_price_minor)\s*::\s*(pg_catalog\.)?(float8|float4|double precision|real)\b/i)
    // Not money, unchanged: the scene order and the photo's size.
    expect(products).toContain('p.scene_order::pg_catalog.float8 AS "sceneOrder"')
  })

  it('gives catalog.ts the same Money as the float8 path for every demo amount and pricing method', async () => {
    const texts = [...DEMO_FIXED, ...OTHER_AMOUNTS].map(String)
    const rows = [
      ...texts.map((text, index) => productRow(index + 1, { priceMinor: text, customPriceMinor: null, calculatedPriceMinor: null })),
      productRow(1001, { priceMinor: '120000', customPriceMinor: '99000', calculatedPriceMinor: null }, { pricingMethod: 'custom', customPriceReason: 'Prix fictif' }),
      productRow(1002, { priceMinor: '120000', customPriceMinor: null, calculatedPriceMinor: '50805' }, { pricingMethod: 'calculated', calculatedActivation: 7 }),
      productRow(1003, { priceMinor: '50805.00', customPriceMinor: null, calculatedPriceMinor: null }),
    ]
    const { db } = mockedConnection(rows)
    const read = await readPublicCatalog(db)
    // The reader types its rows loosely (catalog.ts and the integration suite cast them the same way).
    const fr = read.frResult as Record<string, unknown>[]
    const ar = read.arResult as Record<string, unknown>[]
    expect(fr).toHaveLength(rows.length)
    expect(ar).toHaveLength(rows.length)
    for (const [index, row] of rows.entries()) {
      const legacy = { ...row, priceMinor: float8(row.priceMinor as string | null), customPriceMinor: float8(row.customPriceMinor as string | null), calculatedPriceMinor: float8(row.calculatedPriceMinor as string | null) }
      const expected = activePriceMinor(legacy)
      expect(expected, `row ${row.id}`).not.toBeNull()
      for (const result of [fr[index], ar[index]]) {
        expect(result.id).toBe(row.id)
        for (const field of MONEY_FIELDS) expect(result[field], `${row.id} ${field}`).toBe(legacy[field])
        expect({ amountMinor: activePriceMinor(result), currency: result.currency }).toEqual({ amountMinor: expected, currency: 'EUR' })
      }
    }
    expect(fr.find((row) => row.id === 1003)?.priceMinor).toBe(50_805)
    expect(read.setting).toEqual({ currency: 'EUR' })
  })

  it('shows no price where the float8 path showed none (a non-integer, zero, negative or unsafe amount)', async () => {
    const texts = ['1.5', '0', '-100', '9007199254740993', '120050.5']
    const { db } = mockedConnection(texts.map((text, index) => productRow(index + 1, { priceMinor: text, customPriceMinor: null, calculatedPriceMinor: null })))
    const read = await readPublicCatalog(db)
    for (const [index, text] of texts.entries()) {
      expect(activePriceMinor((read.frResult as Record<string, unknown>[])[index]), text).toBeNull()
      expect(activePriceMinor({ pricingMethod: 'fixed', priceMinor: float8(text) }), `${text} (float8)`).toBeNull()
    }
  })
})
