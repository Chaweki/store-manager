import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { APPROVED, DOWN_SQL, REWRITES, UP_SQL } from '../migrations/20261115_190000_v200_pricing_guard_locks'

// The definitions the migration pins (APPROVED), recomputed from their source of truth: the calculated-pricing
// migrations that create the three guards, and REWRITES. The PostgreSQL behaviour (drift refused, nothing changed, up and
// down) was checked by an integration test that is not part of this repository.
// Not in src/migrations: Payload's migrate imports every file there (readMigrationFiles), a test file included.

const SOURCES: Readonly<Record<string, string>> = {
  'public.djs_calculated_draft_guard()': '../migrations/20261105_200903_v209_calculated_price_drafts.ts',
  'public.djs_calc_approval_guard()': '../migrations/20261106_162615_v209_calculated_price_approvals.ts',
  'public.djs_calc_approval_selling_calculated()': '../migrations/20261106_193035_v209_calculated_price_activation.ts',
}
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const copies = (text: string, part: string) => text.split(part).length - 1

/** The function's body exactly as its migration hands it to PostgreSQL: the text between `AS $$` and `$$;`. */
function originalBody(fn: string): string {
  const text = readFileSync(fileURLToPath(new URL(SOURCES[fn], import.meta.url)), 'utf8').replace(/\r/g, '')
  const marker = `CREATE FUNCTION ${fn.slice('public.'.length, fn.indexOf('('))}() RETURNS trigger LANGUAGE plpgsql AS $$`
  expect({ fn, definitions: copies(text, marker) }).toEqual({ fn, definitions: 1 })
  // No escape or placeholder: the template literal's text is the stored body.
  expect({ fn, escapes: /\\|\$\{/.test(text) }).toEqual({ fn, escapes: false })
  const start = text.indexOf(marker) + marker.length
  return text.slice(start, text.indexOf('$$;', start))
}

function rewrite(fn: string, body: string, direction: 'up' | 'down'): string {
  const steps = REWRITES.filter((each) => each.fn === fn)
  let result = body
  for (const step of direction === 'up' ? steps : [...steps].reverse()) {
    const [from, to] = direction === 'up' ? [step.before, step.after] : [step.after, step.before]
    expect({ fn, from: from.slice(0, 60), copies: copies(result, from) }).toEqual({ fn, from: from.slice(0, 60), copies: 1 })
    result = result.replace(from, to)
  }
  return result
}

describe('pricing guard locks: the pinned definitions', () => {
  it('pins exactly the three guards, each with an original and a rewritten body', () => {
    expect(Object.keys(APPROVED).sort()).toEqual(Object.keys(SOURCES).sort())
    expect([...new Set(REWRITES.map((each) => each.fn))].sort()).toEqual(Object.keys(SOURCES).sort())
  })

  it('pins the bodies the calculated-pricing migrations create, and the bodies up writes from them', () => {
    for (const fn of Object.keys(SOURCES)) {
      const original = originalBody(fn)
      const rewritten = rewrite(fn, original, 'up')
      expect({ fn, original: sha256(original), rewritten: sha256(rewritten) }).toEqual({ fn, ...APPROVED[fn] })
      expect({ fn, restored: rewrite(fn, rewritten, 'down') === original }).toEqual({ fn, restored: true })
    }
  })

  it('keeps every original lock in the fallback branch and adds only calls to the reviewed pricing hold', () => {
    for (const fn of Object.keys(SOURCES)) {
      const original = originalBody(fn)
      const rewritten = rewrite(fn, original, 'up')
      const locks = (text: string) => (text.match(/FOR (?:KEY )?SHARE;/g) ?? []).length
      // The direct product and store-currency locks survive in the fallback; the quote, draft and review locks are untouched.
      expect({ fn, locks: locks(rewritten) }).toEqual({ fn, locks: locks(original) })
      expect({ fn, holds: (rewritten.match(/PERFORM public\.djs_runtime_pricing_hold\(NEW\.product_id, (?:true|false), (?:true|false)\);/g) ?? []).length }).toEqual({ fn, holds: 1 })
      expect({ fn, definer: /SECURITY DEFINER|SET search_path/i.test(rewritten) }).toEqual({ fn, definer: false })
    }
  })

  it('makes up require the original bodies before and the rewritten ones after, and down the reverse', () => {
    const position = (sql: string, body: string) => sql.indexOf(`'${body}'`)
    const loop = (sql: string) => sql.indexOf('FOR step IN')
    for (const { original, rewritten } of Object.values(APPROVED)) {
      expect(position(UP_SQL, original)).toBeGreaterThan(-1)
      expect(position(UP_SQL, original)).toBeLessThan(loop(UP_SQL))
      expect(position(UP_SQL, rewritten)).toBeGreaterThan(loop(UP_SQL))
      expect(position(DOWN_SQL, rewritten)).toBeLessThan(loop(DOWN_SQL))
      expect(position(DOWN_SQL, original)).toBeGreaterThan(loop(DOWN_SQL))
    }
    for (const sql of [UP_SQL, DOWN_SQL]) {
      expect(sql).toContain('is not the approved definition before this step')
      expect(sql).toContain('is not the approved definition after this step')
      expect(sql).not.toContain('${')
    }
  })

  it('pins a body to the character: any drift changes its fingerprint', () => {
    const body = originalBody('public.djs_calc_approval_selling_calculated()')
    expect(sha256(body)).toBe(APPROVED['public.djs_calc_approval_selling_calculated()'].original)
    for (const drift of [body.replace('FOR SHARE', 'FOR KEY SHARE'), `${body} `, body.replace('RETURN NEW', 'RETURN NULL')]) expect(sha256(drift)).not.toBe(sha256(body))
  })
})
