import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactNode } from 'react'

// The « Arrondi des prix » page: owner session first, the existing readers only (store currency and
// store rules), read only outside V3, and an error alert (nothing else) when a read fails.
const mocks = vi.hoisted(() => ({ session: vi.fn(), history: vi.fn(), currency: vi.fn(), authority: vi.fn(), redirect: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
vi.mock('@/cms/pricing-reference-writes', () => ({ readPricingReferenceHistory: mocks.history }))
vi.mock('@/cms/native-reads', () => ({ readStoreCurrency: mocks.currency }))
vi.mock('@/cms/runtime-boundary', () => ({ databaseAuthority: mocks.authority }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({ ManagerShell: ({ children }: { children: ReactNode }) => createElement('main', null, children) }))
import PriceRoundingPage from './page'

const session = { user: { id: 1 }, db: {} }
const owner = { id: 1, label: 'proprietaire@exemple.test' }
const RULES = [{ id: 2, revision: 1, increments: { DZD: 10000 }, supersedes: null, supersededAt: null, createdAt: '2026-12-01T15:10:00.000Z', createdBy: owner }]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(session)
  mocks.currency.mockResolvedValue({ currency: 'DZD' })
  mocks.authority.mockReturnValue('v3')
  mocks.history.mockResolvedValue({ storeRules: RULES })
})

describe('« Arrondi des prix » page', () => {
  it('redirects without an owner session before reading anything', async () => {
    mocks.session.mockResolvedValue(null)
    mocks.redirect.mockImplementation(() => { throw new Error('redirect') })
    await expect(PriceRoundingPage()).rejects.toThrow('redirect')
    expect(mocks.redirect).toHaveBeenCalledWith('/manager/login')
    expect(mocks.history).not.toHaveBeenCalled()
    expect(mocks.currency).not.toHaveBeenCalled()
  })

  it('reads the selling currency and the store rules through the existing readers, and offers the form on V3', async () => {
    const html = renderToStaticMarkup(await PriceRoundingPage())
    expect(mocks.currency).toHaveBeenCalledWith(session)
    expect(mocks.history).toHaveBeenCalledWith(session.db, session.user, 'storeRules')
    expect(html).toContain('Prix en dinars algériens')
    expect(html).toContain('value="100"')
    expect(html).toContain('Vérifier et enregistrer')
    expect(html).not.toContain('Modifications indisponibles')
  })

  it('is read only under V2: the rule shown, no form', async () => {
    mocks.authority.mockReturnValue('v2')
    const html = renderToStaticMarkup(await PriceRoundingPage())
    expect(html).toContain('Modifications indisponibles')
    expect(html).not.toContain('Vérifier et enregistrer')
    expect(html).toContain('Multiple de')
  })

  it('shows an error alert, and nothing else, when a read fails or the currency is unknown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failures = [
      () => mocks.currency.mockRejectedValue(new Error('test')),
      () => mocks.history.mockRejectedValue(new Error('test')),
      () => mocks.currency.mockResolvedValue({ currency: 'GBP' }),
      () => mocks.history.mockResolvedValue({ storeRules: [{ ...RULES[0], supersededAt: '2026-12-02T10:00:00.000Z' }] }),
    ]
    for (const fail of failures) {
      mocks.currency.mockResolvedValue({ currency: 'DZD' })
      mocks.history.mockResolvedValue({ storeRules: RULES })
      fail()
      const html = renderToStaticMarkup(await PriceRoundingPage())
      expect(html).toContain('role="alert"')
      expect(html).toContain('Arrondi des prix indisponible')
      expect(html).toContain('href="/manager/price-rounding"')
      expect(html).not.toContain('Vérifier et enregistrer')
    }
    expect(log).toHaveBeenCalledWith('Manager price rounding query failed')
    log.mockRestore()
  })
})
