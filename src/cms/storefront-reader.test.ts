import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertStorefrontReadOnly } from './storefront-reader'

afterEach(() => vi.unstubAllEnvs())

describe('storefront database boundary', () => {
  it('requires the connected role and rejects an effective write grant', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ forbidden: true }] })
    await expect(assertStorefrontReadOnly({ query } as never, 'reader', 'catalog')).rejects.toThrow('not read-only')
    expect(query.mock.calls[0][1]).toEqual(['reader', 'catalog'])
    // TEMPORARY is refused in every form (no PUBLIC-only exception); every catalogue name is pg_catalog-qualified.
    const sql = String(query.mock.calls[0][0])
    expect(sql).toContain("OR pg_catalog.has_database_privilege(current_user,d.oid,'TEMPORARY')))")
    expect(sql).not.toContain('aclexplode')
    expect(sql.replace(/pg_catalog\.pg_[a-z_]+/g, '')).not.toMatch(/(?<![.\w])pg_(?:roles|auth_members|database|namespace|class|attribute|proc)\b/)
    expect(sql.replace(/pg_catalog\.has_[a-z_]+\(/g, '')).not.toMatch(/(?<![.\w])has_[a-z_]+_privilege\(/)
    query.mockResolvedValue({ rows: [{ forbidden: false }] })
    await expect(assertStorefrontReadOnly({ query } as never, 'reader', 'catalog')).resolves.toBeUndefined()
    query.mockResolvedValue({ rows: [] })
    await expect(assertStorefrontReadOnly({ query } as never, 'reader', 'catalog')).rejects.toThrow('not read-only')
  })

  it('refuses a Manager signing secret before opening a pool', async () => {
    vi.stubEnv('DJS_PAYLOAD_SECRET', 'not-a-real-secret')
    const { storefrontPool } = await import('./storefront-reader')
    expect(() => storefrontPool()).toThrow('Privileged configuration')
  })
})
