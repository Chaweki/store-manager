import { describe, expect, it } from 'vitest'
import { definerProblems, REVIEWED_DEFINER_SERVER_MAJOR, reviewedDefiners, verifyPrivileges, type DefinerRow } from '../../database/v205-local-proof/verify-privileges.mjs'
import { comparePrivileges, privilegeBaseline } from '../../database/v205-local-proof/privilege-baseline.mjs'

describe('disposable privilege baseline', () => {
  it('accepts exactly the baseline', () => expect(comparePrivileges(privilegeBaseline)).toEqual([]))
  it('reports both unexpected and missing permissions', () => {
    const extra = 'djs_proof_storefront|table|public.users|UPDATE'
    expect(comparePrivileges([...privilegeBaseline.slice(1), extra])).toEqual([
      `unexpected: ${extra}`, `missing: ${privilegeBaseline[0]}`,
    ])
  })
})

it('fails before catalog comparison if a proof role is missing', async () => {
  const db = { query: async () => ({ rows: [{ rolname: 'djs_proof_manager' }] }) }
  await expect(verifyPrivileges(db)).rejects.toThrow('proof roles missing')
})

// The reviewed SECURITY DEFINER allowlist. The real-catalog proof and the drift negatives ran in scripts that are not
// part of this repository.
describe('reviewed SECURITY DEFINER functions', () => {
  const reviewed = (): DefinerRow[] => Object.entries(reviewedDefiners).map(([name, sha256]) => ({
    name, sha256, trigger: true, config: ['search_path=pg_catalog, pg_temp'], table_owner: true, owner_only: true,
  }))
  const one = (change: Partial<DefinerRow>): DefinerRow[] => reviewed().map((row, index) => (index === 0 ? { ...row, ...change } : row))
  const first = Object.keys(reviewedDefiners)[0]

  it('pins exactly the five revision trigger functions of the revisions-and-receipts migration', () => {
    expect(Object.keys(reviewedDefiners).sort()).toEqual([
      'public.djs_product_revision_from_product_rows()',
      'public.djs_product_revision_from_products()',
      'public.djs_product_revision_from_version_rows()',
      'public.djs_product_revision_from_versions()',
      'public.djs_product_revision_truncated()',
    ])
    for (const sha of Object.values(reviewedDefiners)) expect(sha).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.isFrozen(reviewedDefiners)).toBe(true)
  })

  it('accepts the reviewed set exactly as pinned, on PostgreSQL 16 only', () => {
    expect(definerProblems(reviewed(), REVIEWED_DEFINER_SERVER_MAJOR)).toEqual([])
    expect(definerProblems(reviewed(), 17)).toHaveLength(5)
    expect(definerProblems(reviewed(), 15)[0]).toContain('pinned on PostgreSQL 16, server is 15')
  })

  it('refuses any other definer, including names that only exist on the prototype', () => {
    for (const name of ['public.djs_v205_probe()', 'constructor', '__proto__', 'toString', 'public.djs_product_revision_from_products(integer)']) {
      expect(definerProblems([...reviewed(), { name, sha256: '', trigger: true, config: null, table_owner: true, owner_only: true }], 16)).toEqual([`unexpected SECURITY DEFINER: ${name}`])
    }
  })

  it('refuses each departure from a pin, and a missing reviewed definer', () => {
    const cases: Array<[Partial<DefinerRow>, string]> = [
      [{ sha256: '0'.repeat(64) }, 'definition changed'],
      [{ sha256: undefined }, 'definition changed'],
      [{ trigger: false }, 'not a trigger function'],
      [{ table_owner: false }, 'not owned by the owner of public.jewelry_products'],
      [{ table_owner: null }, 'not owned by the owner of public.jewelry_products'],
      [{ config: null }, 'search_path is not pg_catalog, pg_temp'],
      [{ config: ['search_path=public, pg_temp'] }, 'search_path is not pg_catalog, pg_temp'],
      [{ config: ['search_path=pg_catalog, pg_temp', 'work_mem=64kB'] }, 'search_path is not pg_catalog, pg_temp'],
      [{ owner_only: false }, 'EXECUTE held by a role other than its owner'],
      [{ owner_only: 'true' }, 'EXECUTE held by a role other than its owner'],
    ]
    for (const [change, why] of cases) expect(definerProblems(one(change), 16)).toEqual([`reviewed SECURITY DEFINER ${first}: ${why}`])
    expect(definerProblems(reviewed().slice(1), 16)).toEqual([`reviewed SECURITY DEFINER missing: ${first}`])
    expect(definerProblems([], 16)).toHaveLength(5)
  })

  it('verifyPrivileges refuses an unreviewed definer before comparing privileges', async () => {
    const queries: string[] = []
    const db = {
      query: async (sql: string) => {
        queries.push(sql)
        if (sql.includes('FROM pg_roles WHERE rolname IN')) return { rows: [{ rolname: 'djs_proof_manager' }, { rolname: 'djs_proof_storefront' }] }
        if (sql.includes('server_version_num')) return { rows: [{ major: 16 }] }
        if (sql.includes('p.prosecdef')) return { rows: [...reviewed(), { name: 'public.djs_v205_probe()', sha256: '', trigger: false, config: null, table_owner: true, owner_only: false }] }
        throw new Error('privilege comparison reached')
      },
    }
    await expect(verifyPrivileges(db)).rejects.toThrow('unexpected SECURITY DEFINER: public.djs_v205_probe()')
    expect(queries).toHaveLength(3)
  })
})
