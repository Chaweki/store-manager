// Every SQL list of currencies equals the registry, and every SQL maximum of an amount in a currency equals the
// registry's bounds (src/domain/currency-registry.ts, src/domain/pricing-bounds-v2.ts). Read as text, no database. The
// effective set on an installed schema is the integration test's (tests/integration/pricing-chain.test.ts).
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import * as s3b from '../migrations/20261130_120000_r29_s3b_pricing_chain'
import { REGISTRY_CURRENCY_CODES, currencyEntry, type RegistryCurrency } from './currency-registry'
import { inputBoundsFor, maxIncrementFor } from './pricing-bounds-v2'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (relative: string) => readFileSync(join(root, relative), 'utf8').replace(/\r\n/g, '\n')
const registry = [...REGISTRY_CURRENCY_CODES].sort()

/** Every SQL list of ISO 4217-shaped codes in `text`: `IN ('EUR', …)` and `ARRAY['AED', …]`, sorted. */
function currencyLists(text: string): string[][] {
  const lists: string[][] = []
  for (const m of text.matchAll(/(?:\bIN \(|ARRAY\[)((?:'[A-Z]{3}'(?:, )?)+)[)\]]/g)) lists.push(m[1].split(',').map((s) => s.trim().slice(1, -1)).sort())
  return lists
}

/** A decimal maximum `max` with `digits` integer digits and `scale` decimals, as a DecimalBound's units. */
const units = (max: string, scale: number) => BigInt(max) * 10n ** BigInt(scale)

describe('SQL currency lists equal the registry', () => {
  it('the store-currency enum that every new currency column uses', () => {
    const v207 = read('src/migrations/20261031_121919_v207_store_currency.ts')
    const values = /CREATE TYPE "public"\."enum_store_currency_currency" AS ENUM\(([^)]*)\)/.exec(v207)![1].split(',').map((s) => s.trim().slice(1, -1))
    expect([...values].sort()).toEqual(registry)
    expect(s3b.UP_SQL.match(/public\.enum_store_currency_currency/g)!.length).toBeGreaterThan(0)
    expect(s3b.UP_SQL).not.toMatch(/(currency|rate_base|rate_quote) (varchar|text)\b/)
  })

  it('every list of the multi-currency pricing-chain migration and of profile file 19', async () => {
    const texts = { migration: s3b.UP_SQL, down: await s3b.downSql(), '19': read('database/v3/profile/19-r29-multi-currency.sql') }
    for (const [name, text] of Object.entries(texts)) {
      const lists = currencyLists(text)
      expect(lists.length, name).toBeGreaterThan(0)
      for (const list of lists) expect(list, name).toEqual(registry)
    }
    expect(s3b.REGISTRY_SQL).toBe(`(${REGISTRY_CURRENCY_CODES.map((c) => `'${c}'`).join(', ')})`)
  })

  it('every currency list of the definers in the installed profile files', () => {
    const sources = readdirSync(join(root, 'database/v3/profile')).filter((f) => f.endsWith('.sql')).map((f) => `database/v3/profile/${f}`)
    let count = 0
    for (const source of sources) for (const list of currencyLists(read(source))) { expect(list, source).toEqual(registry); count++ }
    // Profile files 05 (1), 06 (2), 10 (1), 11 (1) and 19 (4).
    expect(count).toBe(9)
  })
})

describe('SQL maxima equal the registry\'s bounds', () => {
  it('a stated gold quote: one per registry currency but USD, at its per-gram scale and business maximum (goldQuotePerGram)', () => {
    const form = s3b.R29_CHECKS.gold_quotes_currency_form_check.expression
    const cases = [...form.matchAll(/WHEN currency = '([A-Z]{3})' THEN CASE WHEN amount_per_gram ~ '\^\(0\|\[1-9\]\[0-9\]\{0,(\d+)\}\)\[\.\]\[0-9\]\{(\d+)\}\$' THEN amount_per_gram::numeric > 0 AND amount_per_gram::numeric <= (\d+) ELSE false END/g)]
    expect(cases.map((c) => c[1]).sort()).toEqual(registry.filter((c) => c !== 'USD'))
    for (const [, code, moreDigits, scale, max] of cases) {
      const bound = inputBoundsFor(code as RegistryCurrency).goldQuotePerGram
      expect([code, Number(scale)]).toEqual([code, bound.scale])
      expect([code, Number(scale)]).toEqual([code, currencyEntry(code as RegistryCurrency).arithmetic.perGramScale])
      expect([code, units(max, Number(scale))]).toEqual([code, bound.max])
      expect([code, Number(moreDigits) + 1]).toEqual([code, max.length])
      expect(s3b.STATED_QUOTE_MAXIMA.find((m) => m.currency === code)).toEqual({ currency: code, digits: max.length, max })
    }
    // USD has one form, the legacy one: its CHECK, kept, holds USD's bound.
    const usd = /CASE WHEN usd_per_gram ~ '\^\(0\|\[1-9\]\[0-9\]\{0,(\d+)\}\)\[\.\]\[0-9\]\{(\d+)\}\$' THEN usd_per_gram::numeric > 0 AND usd_per_gram::numeric <= (\d+) ELSE false END/.exec(s3b.OLD_CHECKS.gold_quotes_usd_per_gram_check)!
    const usdBound = inputBoundsFor('USD').goldQuotePerGram
    expect([Number(usd[2]), units(usd[3], Number(usd[2]))]).toEqual([usdBound.scale, usdBound.max])
    expect(form).not.toContain("'USD'")
    // A bound per-gram amount fits the largest maximum, and no more digits.
    const widest = Math.max(...registry.map((c) => String(inputBoundsFor(c as RegistryCurrency).goldQuotePerGram.max / 10n ** 4n).length))
    expect(s3b.UP_SQL).toContain(`quote_amount_per_gram ~ '^(0|[1-9][0-9]{0,${widest - 1}})[.][0-9]{4}$'`)
  })

  it('the store-rules increment: 1 to 10^(e + 4) for every registry currency, in the migration and the writer', () => {
    for (const code of registry) expect(maxIncrementFor(code as RegistryCurrency)).toBe(1_000_000n)
    expect(s3b.UP_SQL).toContain('store_rules_increment >= 1 AND store_rules_increment <= 1000000')
    const writer = read('database/v3/profile/19-r29-multi-currency.sql')
    expect(writer).toContain("e.v::pg_catalog.text !~ '^[1-9][0-9]{0,6}$'")
    expect(writer).toContain('e.v::pg_catalog.text::pg_catalog.numeric > 1000000')
  })

  it('the rate: 10 decimals in (0, 10^9], in the bindings and the writer', () => {
    expect(s3b.UP_SQL).toContain("CASE WHEN rate ~ '^(0|[1-9][0-9]{0,9})[.][0-9]{10}$' THEN rate::numeric > 0 AND rate::numeric <= 1000000000 ELSE false END")
    const writer = read('database/v3/profile/19-r29-multi-currency.sql')
    expect(writer).toContain("p_rate !~ '^(0|[1-9][0-9]{0,9})[.][0-9]{10}$'")
    expect(writer).toContain('p_rate::pg_catalog.numeric <= 0 OR p_rate::pg_catalog.numeric > 1000000000')
  })
})
