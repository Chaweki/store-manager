import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactNode } from 'react'

// The « Taux de change » page: owner session first, the existing reader only, read only outside V3,
// and an error alert (nothing else) when a read fails or the records disagree.
const mocks = vi.hoisted(() => ({ session: vi.fn(), history: vi.fn(), authority: vi.fn(), redirect: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
vi.mock('@/cms/pricing-reference-writes', () => ({ readPricingReferenceHistory: mocks.history }))
vi.mock('@/cms/runtime-boundary', () => ({ databaseAuthority: mocks.authority }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({ ManagerShell: ({ children }: { children: ReactNode }) => createElement('main', null, children) }))
import ExchangeRatesPage from './page'

const session = { user: { id: 1 }, db: {} }
const owner = { id: 1, label: 'proprietaire@exemple.test' }
const PROFILES = [{ id: 1, kind: 'official', label: 'Banque A (fictive)', createdAt: '2026-11-28T10:00:00.000Z', createdBy: owner, deactivation: null }]
const RATES = [{ id: 2, profileId: 1, base: 'EUR', quote: 'DZD', rate: '150.0000000000', revision: 1, supersedes: null, supersededAt: null, createdAt: '2026-12-03T09:40:00.000Z', createdBy: owner }]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(session)
  mocks.authority.mockReturnValue('v3')
  mocks.history.mockImplementation(async (_db: unknown, _user: unknown, kind: string) => (kind === 'profiles' ? { profiles: PROFILES } : { rates: RATES }))
})

describe('« Taux de change » page', () => {
  it('redirects without an owner session before reading anything', async () => {
    mocks.session.mockResolvedValue(null)
    mocks.redirect.mockImplementation(() => { throw new Error('redirect') })
    await expect(ExchangeRatesPage()).rejects.toThrow('redirect')
    expect(mocks.redirect).toHaveBeenCalledWith('/manager/login')
    expect(mocks.history).not.toHaveBeenCalled()
  })

  it('reads the sources and rates through the existing reader, for this owner, and offers the writes on V3', async () => {
    const html = renderToStaticMarkup(await ExchangeRatesPage())
    expect(mocks.history).toHaveBeenCalledWith(session.db, session.user, 'profiles')
    expect(mocks.history).toHaveBeenCalledWith(session.db, session.user, 'rates')
    expect(html).toContain('Banque A (fictive)')
    expect(html).toContain('150,0000')
    expect(html).toContain('Ajouter une source')
    expect(html).not.toContain('Modifications indisponibles')
  })

  it('is read only under V2 (the routes answer 503 there): no form, the reason said', async () => {
    for (const authority of ['v2', null]) {
      mocks.authority.mockReturnValue(authority)
      const html = renderToStaticMarkup(await ExchangeRatesPage())
      expect(html).toContain('Modifications indisponibles')
      expect(html).not.toContain('Ajouter une source')
      expect(html).toContain('Banque A (fictive)')
    }
  })

  it('shows an error alert, and nothing else, when a read fails or the records disagree', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failures = [
      () => mocks.history.mockRejectedValue(new Error('test')),
      () => mocks.history.mockImplementation(async (_db: unknown, _user: unknown, kind: string) => (kind === 'profiles' ? { profiles: [] } : { rates: RATES })),
    ]
    for (const fail of failures) {
      fail()
      const html = renderToStaticMarkup(await ExchangeRatesPage())
      expect(html).toContain('role="alert"')
      expect(html).toContain('Taux de change indisponibles')
      expect(html).toContain('href="/manager/exchange-rates"')
      expect(html).not.toContain('Banque A')
      expect(html).not.toContain('Ajouter une source')
    }
    expect(log).toHaveBeenCalledWith('Manager exchange rates query failed')
    log.mockRestore()
  })
})
