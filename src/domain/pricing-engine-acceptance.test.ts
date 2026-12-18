// The engines accepted for new approvals, pinned against the database: they must be exactly the engines the pricing
// chain's CHECKs admit, minus the retired engine v1. So the application never accepts an engine the database would
// refuse, and never silently accepts engine v1 again (pricing-engine-acceptance.ts).
//
// The migration is read as text, strictly: its engine identifier, the v2 binding forms, and the three CHECKs that
// carry `pricing_engine` (drafts, approvals, activations). Every condition on `pricing_engine` in them must be one this
// parser knows; anything missing or unknown fails the test rather than being guessed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { CALCULATED_DRAFT_ENGINE } from './calculated-price-draft'
import { R29_ENGINE_ID } from './calculated-price-draft-v2'
import {
  PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS,
  RETIRED_PRICING_ENGINES,
  isPricingEngineAcceptedForNewApprovals,
  pricingEngineOfColumn,
} from './pricing-engine-acceptance'

const ROOT = join(__dirname, '..', '..')
const S3B_MIGRATION = join(ROOT, 'src', 'migrations', '20261130_120000_r29_s3b_pricing_chain.ts')

/** The CHECKs of the pricing-chain migration that decide which engines a draft, an approval and an activation may name. */
const ENGINE_CHECKS = ['calculated_price_drafts_r29_check', 'calculated_price_approvals_r29_check', 'calculated_price_activations_r29_check'] as const
type EngineCheck = (typeof ENGINE_CHECKS)[number]

const ENGINE_REFERENCE = "pricing_engine = '${R29_ENGINE}'"
const V1_BRANCH = 'CASE WHEN pricing_engine IS NULL THEN '

function exactlyOnce(text: string, pattern: RegExp, what: string): RegExpExecArray {
  const matches = [...text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))]
  if (matches.length !== 1) throw new Error(`pricing-chain migration: ${what} found ${matches.length} times, expected once`)
  return matches[0]
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

/**
 * The engines each engine CHECK admits, as engine identifiers: `pricing_engine IS NULL` is engine v1
 * (`CALCULATED_DRAFT_ENGINE`), `pricing_engine = '${R29_ENGINE}'` is the migration's engine v2 identifier. Throws when
 * any expected text is missing or a condition on `pricing_engine` is not one of the known forms.
 */
function enginesAdmittedByPricingChain(source: string): Readonly<Record<EngineCheck, readonly string[]>> {
  const text = source.replace(/\r\n/g, '\n')
  const engine = exactlyOnce(text, /^export const R29_ENGINE = '([a-z0-9][a-z0-9.-]{0,63})'$/m, 'R29_ENGINE')[1]
  const forms = exactlyOnce(text, /^const V2_BINDING_FORMS = `([^`]*)`$/m, 'V2_BINDING_FORMS')[1]
  if (!forms.startsWith(`${ENGINE_REFERENCE}\n`) || occurrences(forms, 'pricing_engine') !== 1) {
    throw new Error('pricing-chain migration: V2_BINDING_FORMS does not start with the engine v2 condition, or names pricing_engine again')
  }
  const start = text.indexOf('\nexport const R29_CHECKS = {\n')
  const end = text.indexOf('\n} as const\n', start)
  if (start < 0 || end < 0) throw new Error('pricing-chain migration: R29_CHECKS not found')
  const block = text.slice(start, end)
  const admitted = {} as Record<EngineCheck, readonly string[]>
  for (const name of ENGINE_CHECKS) {
    const head = `\n  ${name}: {\n`
    if (occurrences(block, head) !== 1) throw new Error(`pricing-chain migration: ${name} not found exactly once`)
    const from = block.indexOf(head)
    const to = block.indexOf('\n  },', from)
    if (to < 0) throw new Error(`pricing-chain migration: ${name} has no end`)
    const entry = block.slice(from, to)
    const expression = exactlyOnce(entry, /^ {4}expression: `([\s\S]*)$/m, `${name} expression`)[1]
    if (!expression.startsWith(V1_BRANCH)) throw new Error(`pricing-chain migration: ${name} does not admit engine v1 by pricing_engine IS NULL first`)
    if (!expression.endsWith(', false) END`,')) throw new Error(`pricing-chain migration: ${name} does not refuse an unreadable engine v2 row`)
    const elseAt = expression.indexOf('\n    ELSE coalesce(')
    if (elseAt < 0) throw new Error(`pricing-chain migration: ${name} has no engine v2 branch`)
    const v2Branch = expression.slice(elseAt)
    const v2ByForms = v2Branch.startsWith('\n    ELSE coalesce(${V2_BINDING_FORMS}\n')
    if (!v2ByForms && occurrences(v2Branch, ENGINE_REFERENCE) !== 1) throw new Error(`pricing-chain migration: ${name} does not require the engine v2 identifier`)
    // Every condition on pricing_engine is one of the known forms: no other engine can be admitted unseen.
    const known = occurrences(expression, V1_BRANCH) + occurrences(expression, ENGINE_REFERENCE) + occurrences(expression, "evidence->>'engine' = pricing_engine")
    if (occurrences(expression, V1_BRANCH) !== 1 || occurrences(expression, 'pricing_engine') !== known) {
      throw new Error(`pricing-chain migration: ${name} has a condition on pricing_engine this test does not know`)
    }
    admitted[name] = Object.freeze([CALCULATED_DRAFT_ENGINE, engine])
  }
  return Object.freeze(admitted)
}

/**
 * The verdict: null when the accepted engines are exactly the admitted ones minus the retired ones (each retired engine
 * still admitted, none accepted twice), a message otherwise.
 */
function engineAcceptanceDeviation(accepted: readonly string[], admitted: readonly string[], retired: readonly string[]): string | null {
  const unknown = accepted.filter((engine) => !admitted.includes(engine))
  if (unknown.length) return `accepted but refused by the database: ${unknown.join(', ')}`
  const revived = accepted.filter((engine) => retired.includes(engine))
  if (revived.length) return `retired but accepted again: ${revived.join(', ')}`
  const withdrawn = admitted.filter((engine) => !accepted.includes(engine) && !retired.includes(engine))
  if (withdrawn.length) return `admitted by the database but neither accepted nor retired: ${withdrawn.join(', ')}`
  if (new Set(accepted).size !== accepted.length) return 'an engine is accepted twice'
  if (retired.some((engine) => !admitted.includes(engine))) return 'a retired engine is no longer admitted: the retirement list is out of date'
  return null
}

const migration = readFileSync(S3B_MIGRATION, 'utf8')

describe('the engines accepted for new approvals', () => {
  it('accepts engine v2 only, from its frozen identifier, in a frozen constant; engine v1 is retired', () => {
    expect(PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS).toEqual([R29_ENGINE_ID])
    expect(PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS).toEqual(['r29-multi-currency-pricing-v1'])
    expect(RETIRED_PRICING_ENGINES).toEqual([CALCULATED_DRAFT_ENGINE])
    expect(RETIRED_PRICING_ENGINES).toEqual(['v2-09-phase1-calculated-pricing'])
    expect(Object.isFrozen(PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS)).toBe(true)
    expect(Object.isFrozen(RETIRED_PRICING_ENGINES)).toBe(true)
  })

  it('equals exactly the engines each engine CHECK admits, minus the retired engine v1', () => {
    const admitted = enginesAdmittedByPricingChain(migration)
    expect(Object.keys(admitted)).toEqual([...ENGINE_CHECKS])
    for (const name of ENGINE_CHECKS) {
      const deviation = engineAcceptanceDeviation(PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS, admitted[name], RETIRED_PRICING_ENGINES)
      expect(deviation, deviation ?? name).toBeNull()
      // The database is unchanged: it still admits both engines; the application refuses engine v1 (the safe direction).
      expect(admitted[name], name).toEqual([CALCULATED_DRAFT_ENGINE, R29_ENGINE_ID])
      for (const engine of PRICING_ENGINES_ACCEPTED_FOR_NEW_APPROVALS) expect(admitted[name], `${name} admits ${engine}`).toContain(engine)
    }
    expect(exactlyOnce(migration, /^export const R29_ENGINE = '([^']*)'$/m, 'R29_ENGINE')[1]).toBe(R29_ENGINE_ID)
  })

  it('fails when an engine is accepted that the database refuses, a retired engine is accepted again, or an admitted engine is dropped unrecorded', () => {
    const admitted = enginesAdmittedByPricingChain(migration).calculated_price_approvals_r29_check
    expect(engineAcceptanceDeviation([R29_ENGINE_ID, 'some-future-engine'], admitted, [CALCULATED_DRAFT_ENGINE])).toContain('refused by the database')
    expect(engineAcceptanceDeviation([CALCULATED_DRAFT_ENGINE, R29_ENGINE_ID], admitted, [CALCULATED_DRAFT_ENGINE])).toContain('retired but accepted again')
    expect(engineAcceptanceDeviation([], admitted, [CALCULATED_DRAFT_ENGINE])).toContain('neither accepted nor retired')
    expect(engineAcceptanceDeviation([R29_ENGINE_ID], admitted, [])).toContain('neither accepted nor retired')
    expect(engineAcceptanceDeviation([R29_ENGINE_ID, R29_ENGINE_ID], admitted, [CALCULATED_DRAFT_ENGINE])).toContain('accepted twice')
    expect(engineAcceptanceDeviation([R29_ENGINE_ID], [R29_ENGINE_ID], [CALCULATED_DRAFT_ENGINE])).toContain('retirement list is out of date')
    expect(engineAcceptanceDeviation([R29_ENGINE_ID], admitted, [CALCULATED_DRAFT_ENGINE])).toBeNull()
  })

  it('parses strictly: missing or unknown CHECK text fails instead of being guessed', () => {
    const lf = migration.replace(/\r\n/g, '\n')
    const mutants: readonly [string, string][] = [
      ['the engine identifier missing', lf.replace(/^export const R29_ENGINE = .*$/m, '')],
      ['the binding forms missing', lf.replace('const V2_BINDING_FORMS = `', 'const V2_FORMS = `')],
      ['the binding forms without the engine condition', lf.replace(`const V2_BINDING_FORMS = \`${ENGINE_REFERENCE}\n`, 'const V2_BINDING_FORMS = `true\n')],
      ['the checks missing', lf.replace('export const R29_CHECKS = {', 'export const OTHER_CHECKS = {')],
      ['the approvals CHECK missing', lf.replace('  calculated_price_approvals_r29_check: {', '  calculated_price_approvals_other_check: {')],
      ['engine v1 admitted otherwise', lf.replace(`calculated_price_drafts_r29_check: {\n    table: 'public.calculated_price_drafts',\n    expression: \`${V1_BRANCH}`, `calculated_price_drafts_r29_check: {\n    table: 'public.calculated_price_drafts',\n    expression: \`CASE WHEN pricing_engine IN ('a', 'b') THEN `)],
      ['a third engine admitted', lf.replace(`${V1_BRANCH}true\n`, `${V1_BRANCH}true\n    WHEN pricing_engine = 'engine-v3' THEN true\n`)],
      ['the activations engine v2 condition removed', lf.replace(`AND pricing_engine = '\${R29_ENGINE}'\`).trim()}`, '`).trim()}')],
    ]
    for (const [what, text] of mutants) {
      expect(text, what).not.toBe(lf)
      expect(() => enginesAdmittedByPricingChain(text), what).toThrow(/^pricing-chain migration: /)
    }
    expect(() => enginesAdmittedByPricingChain('')).toThrow(/^pricing-chain migration: /)
  })
})

describe('the engine a stored row names, and its acceptance', () => {
  it('reads NULL as engine v1, the engine v2 identifier as engine v2, and nothing else', () => {
    expect(pricingEngineOfColumn(null)).toBe(CALCULATED_DRAFT_ENGINE)
    expect(pricingEngineOfColumn(R29_ENGINE_ID)).toBe(R29_ENGINE_ID)
    for (const value of [undefined, '', CALCULATED_DRAFT_ENGINE, `${R29_ENGINE_ID} `, R29_ENGINE_ID.toUpperCase(), 'r29-multi-currency-pricing-v2', 0, {}]) {
      expect(pricingEngineOfColumn(value), String(value)).toBeNull()
    }
  })

  it('accepts exactly the constant’s engines: engine v2, never the retired engine v1', () => {
    expect(isPricingEngineAcceptedForNewApprovals(R29_ENGINE_ID)).toBe(true)
    for (const value of [CALCULATED_DRAFT_ENGINE, null, undefined, '', 'r29-multi-currency-pricing-v2', ['r29-multi-currency-pricing-v1'], 1]) {
      expect(isPricingEngineAcceptedForNewApprovals(value), String(value)).toBe(false)
    }
  })
})
