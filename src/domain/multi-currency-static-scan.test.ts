// Static scan of the gold-pricing and exchange-rate source files for currency and country literals.
//
// Scope: only the gold-pricing and exchange-rate paths listed below (the engines, quotes, the
// rate parser, bounds, drafts, approvals, activations and their views). Unrelated settings, owner-entered labels and
// time-zone code are not scanned. Two files are excluded on purpose, as the only places currency facts may live:
// the registry (`currency-registry.ts`) and the existing store-currency list it is checked against (`currency.ts`).
//
// It fails on:
// - a currency-code literal ('XXX') beyond the recorded count of a file. Today's literals are engine v1's USD-only
//   contract, allow-listed file by file: the count may fall, never rise, and a file not listed allows none;
// - any two-letter upper-case literal ('XX', the ISO 3166 shape);
// - a country name inside a string literal.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')

const DOMAIN_FILES = [
  'calculated-pricing.ts', 'calculated-price-draft.ts', 'gold-quote.ts', 'active-price.ts', 'exact-rational.ts',
  'exchange-rate.ts', 'pricing-bounds-v2.ts', 'calculated-pricing-v2.ts', 'calculated-price-draft-v2.ts',
] as const

/** Pricing views that the name patterns below do not catch. */
const VIEW_FILES = [
  'src/components/manager/ProductPriceStep.tsx',
  'src/app/(manager)/manager/pricing/page.tsx',
  'src/app/(manager)/manager/gold-rates/page.tsx',
  'src/app/(manager)/manager/[id]/calculated-price/page.tsx',
] as const

const NOT_SCANNED = ['src/domain/currency-registry.ts', 'src/domain/currency.ts'] as const

function sources(dir: string, include: (name: string) => boolean): string[] {
  return readdirSync(join(ROOT, dir)).filter((name) => include(name) && !/\.test\.tsx?$/.test(name)).map((name) => `${dir}/${name}`)
}

function scannedFiles(): string[] {
  return [
    ...DOMAIN_FILES.map((name) => `src/domain/${name}`),
    ...sources('src/components/manager', (name) => /^(calculated-price|gold-quote)[^/]*\.ts$/.test(name) || /^(CalculatedPrice|GoldQuote)[^/]*\.tsx$/.test(name)),
    ...sources('src/cms', (name) => /^(calculated-price|gold-quotes)[^/]*\.ts$/.test(name)),
    ...sources('src/server/modules/calculated-prices', (name) => name.endsWith('.ts')),
    ...sources('src/server/modules/gold-quotes', (name) => name.endsWith('.ts')),
    ...VIEW_FILES,
  ].sort()
}

/**
 * Currency-code literals recorded when the currency registry was introduced: engine v1's USD-only contract and the
 * closed list of four codes it validates. Reason for every entry: engine v1 and its paths are frozen; a count falls
 * only when the registry replaces a literal.
 */
const CURRENCY_LITERAL_ALLOWANCE: Readonly<Record<string, number>> = Object.freeze({
  'src/app/(manager)/manager/pricing/page.tsx': 1,
  'src/cms/calculated-price-activations.ts': 1,
  'src/cms/calculated-price-approvals.ts': 2,
  'src/cms/calculated-price-drafts.ts': 2,
  'src/cms/calculated-price-verdict.ts': 1,
  'src/components/manager/GoldQuoteSettings.tsx': 1,
  'src/components/manager/ProductPriceStep.tsx': 1,
  'src/components/manager/calculated-price-activation-state.ts': 1,
  'src/components/manager/calculated-price-approval-contract.ts': 5,
  'src/components/manager/calculated-price-draft-view.ts': 1,
  'src/components/manager/gold-quote-view.ts': 1,
  'src/domain/calculated-pricing.ts': 1,
  'src/server/modules/calculated-prices/approvals.ts': 4,
})

/** Three-letter upper-case literals that are not currencies: Unicode normalization form, time zone. */
const NOT_CURRENCIES = new Set(["'NFC'", "'UTC'"])

const CURRENCY_LITERAL = /(['"`])[A-Z]{3}\1/g
const COUNTRY_CODE_LITERAL = /(['"`])[A-Z]{2}\1/g
const STRING_LITERAL = /(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g
const COUNTRY_NAME = /alg[eé]ri|الجزائر|[eé]mirat|الإمارات|united states|[eé]tats[- ]unis|الولايات المتحدة|\bfrance\b/i

const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')

describe('static scan of the gold-pricing and exchange-rate paths', () => {
  it('covers the listed files, and leaves the registry and the store-currency list out', () => {
    const files = scannedFiles()
    for (const file of [...DOMAIN_FILES.map((name) => `src/domain/${name}`), ...VIEW_FILES]) expect(existsSync(join(ROOT, file)), file).toBe(true)
    for (const file of NOT_SCANNED) {
      expect(existsSync(join(ROOT, file)), file).toBe(true)
      expect(files).not.toContain(file)
    }
    for (const file of Object.keys(CURRENCY_LITERAL_ALLOWANCE)) expect(files, file).toContain(file)
    expect(files.length).toBeGreaterThanOrEqual(45)
  })

  it('finds no currency-code literal beyond each file’s recorded count (a ratchet: counts may only fall)', () => {
    const over: string[] = []
    for (const file of scannedFiles()) {
      const found = (read(file).match(CURRENCY_LITERAL) ?? []).filter((literal) => !NOT_CURRENCIES.has(literal))
      const allowed = CURRENCY_LITERAL_ALLOWANCE[file] ?? 0
      if (found.length > allowed) over.push(`${file}: ${found.length} > ${allowed} (${[...new Set(found)].join(', ')})`)
    }
    expect(over).toEqual([])
  })

  it('finds no currency-code literal at all in the engine v2 files', () => {
    for (const name of ['exchange-rate.ts', 'pricing-bounds-v2.ts', 'calculated-pricing-v2.ts', 'calculated-price-draft-v2.ts']) {
      const found = (read(`src/domain/${name}`).match(CURRENCY_LITERAL) ?? []).filter((literal) => !NOT_CURRENCIES.has(literal))
      expect(found, name).toEqual([])
    }
  })

  it('finds no two-letter country-code literal and no country name in a string literal', () => {
    const found: string[] = []
    for (const file of scannedFiles()) {
      const text = read(file)
      for (const literal of text.match(COUNTRY_CODE_LITERAL) ?? []) found.push(`${file}: ${literal}`)
      for (const match of text.matchAll(STRING_LITERAL)) if (COUNTRY_NAME.test(match[2])) found.push(`${file}: ${match[0]}`)
    }
    expect(found).toEqual([])
  })

  it('would catch a new literal (self-check on synthetic text)', () => {
    expect("const c = 'EUR'".match(CURRENCY_LITERAL)).toEqual(["'EUR'"])
    expect('const d = "DZ"'.match(COUNTRY_CODE_LITERAL)).toEqual(['"DZ"'])
    expect(COUNTRY_NAME.test('prix en Algérie')).toBe(true)
    expect(COUNTRY_NAME.test('Émirats arabes unis')).toBe(true)
    expect(COUNTRY_NAME.test('Dollars US uniquement')).toBe(false)
    expect("'NFC'".match(CURRENCY_LITERAL)?.filter((literal) => !NOT_CURRENCIES.has(literal))).toEqual([])
  })
})
