import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactNode } from 'react'

// The « Cours de l’or » page: owner session first, the existing reader only (every currency), read
// only outside V3, the breadcrumbs « Prix et or › Cours de l’or », and an error alert (nothing else) when the read fails
// or a chain has no active quote or two. Fictional quotes only.
const mocks = vi.hoisted(() => ({ session: vi.fn(), history: vi.fn(), authority: vi.fn(), redirect: vi.fn(), shell: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
vi.mock('@/cms/gold-quotes', () => ({ readGoldQuoteHistoryV2: mocks.history }))
vi.mock('@/cms/runtime-boundary', () => ({ databaseAuthority: mocks.authority }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({
  ManagerShell: (props: { children: ReactNode; section: string; breadcrumbs: { label: string }[] }) => { mocks.shell(props.section, props.breadcrumbs); return createElement('main', null, props.children) },
}))
import GoldRatesPage from './page'

const session = { user: { id: 1 }, db: {} }
const OWNER = { id: 1, label: 'proprietaire@exemple.test' }
const RECORDS = [
  { id: 1, karat: 18, currency: 'EUR', form: 'stated', revision: 1, amountPerGram: '101.5000', createdAt: '2026-12-03T10:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
  { id: 2, karat: 18, currency: 'USD', form: 'legacy', revision: 1, amountPerGram: '70.0000', createdAt: '2026-12-03T10:00:00.000Z', createdBy: OWNER, supersedes: null, supersededAt: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(session)
  mocks.authority.mockReturnValue('v3')
  mocks.history.mockResolvedValue(RECORDS)
})

describe('« Cours de l’or » page', () => {
  it('redirects without an owner session before reading anything', async () => {
    mocks.session.mockResolvedValue(null)
    mocks.redirect.mockImplementation(() => { throw new Error('redirect') })
    await expect(GoldRatesPage()).rejects.toThrow('redirect')
    expect(mocks.redirect).toHaveBeenCalledWith('/manager/login')
    expect(mocks.history).not.toHaveBeenCalled()
  })

  it('reads every chain through the existing reader, for this owner, under « Prix et or › Cours de l’or », with the writes on V3', async () => {
    const html = renderToStaticMarkup(await GoldRatesPage())
    expect(mocks.history).toHaveBeenCalledWith(session.db, session.user)
    expect(mocks.shell).toHaveBeenCalledWith('gold', [{ label: 'Prix et or' }, { label: 'Cours de l’or' }])
    expect(html).toContain('Cours en euros')
    expect(html).toContain('Cours en dollars américains')
    expect(html).toContain('101,5000')
    expect(html).toContain('Ajouter un cours')
    expect(html).not.toContain('Modifications indisponibles')
  })

  it('keeps only the USD write on the V2 stack (multi-currency pricing runs on V3 only)', async () => {
    mocks.authority.mockReturnValue('v2')
    const html = renderToStaticMarkup(await GoldRatesPage())
    expect(html).not.toContain('Modifications indisponibles')
    expect(html).toContain('Ajouter un cours')
    expect(html).toContain('Mettre à jour le cours de l’or 18 carats en dollars américains')
    expect(html).not.toContain('Mettre à jour le cours de l’or 18 carats en euros')
    expect(html).toContain('101,5000')
  })

  it('is read only under an unknown authority: no add or update offered, the reason said', async () => {
    mocks.authority.mockReturnValue(null)
    const html = renderToStaticMarkup(await GoldRatesPage())
    expect(html).toContain('Modifications indisponibles')
    expect(html).not.toContain('Ajouter un cours')
    expect(html).not.toContain('Mettre à jour le cours')
    expect(html).toContain('101,5000')
  })

  it('shows an error alert, and nothing else, when the read fails or a chain has no active quote or two', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failures = [
      () => mocks.history.mockRejectedValue(new Error('test')),
      () => mocks.history.mockResolvedValue([RECORDS[0], { ...RECORDS[0], id: 3, revision: 2, supersedes: 1 }]),
      () => mocks.history.mockResolvedValue([{ ...RECORDS[0], supersededAt: '2026-12-04T00:00:00.000Z' }]),
    ]
    for (const fail of failures) {
      fail()
      const html = renderToStaticMarkup(await GoldRatesPage())
      expect(html).toContain('role="alert"')
      expect(html).toContain('Cours de l’or indisponibles')
      expect(html).toContain('Rien n’a été modifié.')
      expect(html).toContain('href="/manager/gold-rates"')
      expect(html).not.toContain('101,5000')
      expect(html).not.toContain('Ajouter un cours')
    }
    expect(log).toHaveBeenCalledWith('Manager gold quote query failed')
    log.mockRestore()
  })
})
