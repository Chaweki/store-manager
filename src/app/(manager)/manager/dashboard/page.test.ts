import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), load: vi.fn(), signals: vi.fn(), redirect: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
vi.mock('@/lib/manager-dashboard', () => ({ loadDashboard: mocks.load }))
vi.mock('@/lib/manager-dashboard-signals', () => ({ loadDashboardSignals: mocks.signals }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
// The page translates its attributes for the request's language (French without the cookie).
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/link', () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement('a', { href, ...props }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({ ManagerShell: ({ children }: { children: ReactNode }) => createElement('main', null, children) }))
import Dashboard from './page'

const quiet = { gold: { ok: true, value: [] }, calculated: { ok: true, value: [] }, photos: { ok: true, value: [] }, collections: { ok: true, value: [] }, activity: { ok: true, value: [] } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue({ db: {}, user: {} })
  mocks.signals.mockResolvedValue(quiet)
})

it('shows one contextual add action and preserves every module destination on the first day', async () => {
  mocks.load.mockResolvedValue({ counts: { total: 0 } })
  const html = renderToStaticMarkup(await Dashboard())
  expect(html.match(/>Ajouter un bijou<\/a>/g)).toHaveLength(1)
  expect(html).toContain('brouillon privé')
  for (const path of ['/manager/new', '/manager/collections', '/manager/photos', '/manager/pricing', '/manager/gold-rates', '/manager/settings']) expect(html).toContain(`href="${path}"`)
  // The navigation's other « Prix et or » pages.
  expect(html).toContain('<a href="/manager/exchange-rates">Taux de change</a>')
  expect(html).toContain('<a href="/manager/price-rounding">Arrondi des prix</a>')
  // The storefront preview and promotions are outside this showcase: neither is linked nor announced.
  expect(html).not.toContain('/manager/preview')
  expect(html).not.toMatch(/Aperçu vitrine|Promotions|À venir/)
  // An empty catalogue reads no signal.
  expect(mocks.signals).not.toHaveBeenCalled()
})

it('retains the header add action for populated and error states', async () => {
  mocks.load.mockResolvedValue({ counts: { total: 1, published: 0, drafts: 1, incomplete: 0 }, attention: [], pending: [], recent: [], products: [] })
  expect(renderToStaticMarkup(await Dashboard()).match(/>Ajouter un bijou<\/a>/g)).toHaveLength(1)
  mocks.load.mockRejectedValue(new Error('unavailable'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const html = renderToStaticMarkup(await Dashboard())
  expect(html.match(/>Ajouter un bijou<\/a>/g)).toHaveLength(1)
  expect(html).toContain('Chiffres indisponibles')
  log.mockRestore()
})

// The action panels.
it('shows every action signal, keeps stale rates apart from blockers, and links each entry where the owner acts', async () => {
  mocks.load.mockResolvedValue({ counts: { total: 3, published: 1, drafts: 2, incomplete: 0 }, attention: [], recent: [], products: [{ id: 1 }],
    pending: [{ id: 7, name: 'Bague Étoile', updatedAt: '2026-11-20T10:00:00.000Z' }] })
  mocks.signals.mockResolvedValue({
    gold: { ok: true, value: [{ karat: 18, currency: 'EUR', age: 'il y a 9 jours' }, { karat: 22, currency: 'USD', age: 'il y a 8 jours' }] },
    calculated: { ok: true, value: [{ id: 3, name: 'Collier Lune', step: 'approval' }, { id: 4, name: 'Bracelet Soleil', step: 'blocked' }, { id: 5, name: 'Pendentif', step: 'publication' }, { id: 6, name: 'Bague Lys', step: 'unavailable' }] },
    photos: { ok: true, value: [{ id: 11, filename: 'essai.jpg', state: 'unattached' }, { id: 12, filename: 'ancienne.jpg', state: 'removed' }] },
    collections: { ok: true, value: [{ id: 2, name: 'Mariage' }] },
    activity: { ok: true, value: [{ productId: 7, name: 'Bague Étoile', versionId: 40, at: '2026-11-20T10:00:00.000Z', published: true }, { productId: 3, name: 'Collier Lune', versionId: 39, at: '2026-11-19T09:00:00.000Z', published: false }] },
  })
  const html = renderToStaticMarkup(await Dashboard())
  expect(mocks.signals).toHaveBeenCalledWith({ db: {}, user: {} }, [{ id: 1 }], expect.any(Date))
  // Pieces with unpublished changes.
  expect(html).toContain('Modifications non publiées')
  expect(html).toContain('href="/manager/7"')
  // A stale rate is a warning; blocked prices have their own list.
  // Each stale rate names its currency, as « Cours de l’or » does.
  const text = html.replace(/<[^>]+>/g, '')
  expect(text).toContain('Or 18 carats en euros')
  expect(text).toContain('Or 22 carats en dollars américains')
  expect(html).toContain('un avertissement, qui ne bloque rien')
  const blockedAt = html.indexOf('Prix calculés bloqués')
  expect(blockedAt).toBeGreaterThan(html.indexOf('Collier Lune'))
  expect(html.indexOf('Bracelet Soleil')).toBeGreaterThan(blockedAt)
  expect(html).toContain('Approbation à donner')
  expect(html).toContain('À publier')
  expect(html).toContain('href="/manager/3/calculated-price"')
  // A product the dashboard could not read stays listed, with its own badge, among the open steps.
  expect(html).toContain('href="/manager/6/calculated-price"')
  expect(html.indexOf('Bague Lys')).toBeLessThan(blockedAt)
  expect(text).toContain('Bague LysIndisponible')
  // Unused photos and collections without a published piece.
  expect(html).toContain('Non attachée')
  expect(html).toContain('Retirée')
  expect(html).toContain('2 photos inutilisées dans la photothèque')
  expect(html).toContain('href="/manager/collections/2"')
  // The activity feed: what each version records, linked to the piece's history.
  expect(html).toContain('href="/manager/7/history"')
  expect(html).toContain('Version publiée enregistrée')
  expect(html).toContain('Version brouillon enregistrée')
  expect(html).not.toContain('Modifiés récemment')
})

it('dates a pending piece without a time with a dash, never an invented date', async () => {
  mocks.load.mockResolvedValue({ counts: { total: 1, published: 1, drafts: 0, incomplete: 0 }, attention: [], recent: [], products: [], pending: [{ id: 7, name: 'Bague Étoile', updatedAt: null }] })
  const html = renderToStaticMarkup(await Dashboard())
  expect(html).not.toContain('1970')
  expect(html).toContain('<span>—</span>')
})

it('shows a signal that could not be read as unavailable, never as nothing to do', async () => {
  mocks.load.mockResolvedValue({ counts: { total: 1, published: 0, drafts: 1, incomplete: 0 }, attention: [], pending: [], recent: [], products: [] })
  mocks.signals.mockResolvedValue({ ...quiet, gold: { ok: false }, calculated: { ok: false }, activity: { ok: false } })
  const html = renderToStaticMarkup(await Dashboard())
  expect(html.match(/Information indisponible pour le moment/g)).toHaveLength(3)
  expect(html).not.toContain('Aucun cours périmé')
  expect(html).toContain('Toutes les photos sont utilisées')
})
