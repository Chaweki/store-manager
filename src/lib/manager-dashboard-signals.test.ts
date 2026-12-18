import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnerSession } from '@/cms/native-auth'
import { R29_ENGINE_ID } from '@/domain/calculated-price-draft-v2'

const mocks = vi.hoisted(() => ({
  quotes: vi.fn(), currency: vi.fn(), drafts: vi.fn(), draft: vi.fn(), published: vi.fn(), reviews: vi.fn(), acknowledgements: vi.fn(),
  approvals: vi.fn(), activations: vi.fn(), library: vi.fn(), versions: vi.fn(), collections: vi.fn(), readiness: vi.fn(), activation: vi.fn(),
  reference: vi.fn(), readinessV2: vi.fn(), activationV2: vi.fn(), v1Accepted: vi.fn(),
}))
// Only the any-engine readers exist here; a call to an engine v1 reader would fail the test.
vi.mock('@/cms/gold-quotes', () => ({ readGoldQuoteHistoryV2: mocks.quotes }))
vi.mock('@/cms/calculated-price-drafts', () => ({ readCalculatedDraftHistoryEveryEngine: mocks.drafts, calculationDigest: () => 'digest' }))
vi.mock('@/cms/calculated-price-reviews', () => ({ readOverlapReviews: mocks.reviews, readBasisAcknowledgementsEveryEngine: mocks.acknowledgements }))
vi.mock('@/cms/calculated-price-approvals', () => ({ readCalculatedPriceApprovalsEveryEngine: mocks.approvals }))
vi.mock('@/cms/calculated-price-activations', () => ({ readCalculatedPriceActivationsEveryEngine: mocks.activations }))
vi.mock('@/cms/native-reads', () => ({ readStoreCurrency: mocks.currency, readProductDraft: mocks.draft, readProductPublished: mocks.published, readMediaLibrary: mocks.library, readProductVersions: mocks.versions }))
vi.mock('@/cms/pricing-impact', () => ({ readPricingReference: mocks.reference }))
vi.mock('@/lib/manager-collections', () => ({ loadCollectionsNative: mocks.collections }))
vi.mock('@/components/manager/calculated-price-readiness', async (original) => ({ ...(await original<object>()), assessCalculatedPriceReadiness: mocks.readiness, engineV1AcceptedForNewApprovals: mocks.v1Accepted }))
vi.mock('@/components/manager/calculated-price-activation-state', () => ({ assessCalculatedPriceActivation: mocks.activation, assessCalculatedPriceActivationV2: mocks.activationV2 }))
vi.mock('@/server/modules/calculated-prices/readiness-v2', async (original) => ({ ...(await original<object>()), assessAnyEngineReadiness: mocks.readinessV2 }))

import { ACTIVITY_LIMIT, CALCULATED_BATCH, loadDashboardSignals, type DashboardProduct } from './manager-dashboard-signals'

const session = { db: {}, user: {} } as unknown as OwnerSession
const now = new Date('2026-11-20T12:00:00.000Z')
// One quote row as readGoldQuoteHistoryV2 returns it: USD in its legacy form, any other currency stated.
const quote = (id: number, karat: number, currency: string, createdAt: string, extra: object = {}) => ({
  id, karat, currency, form: currency === 'USD' ? 'legacy' : 'stated', revision: 1, amountPerGram: currency === 'DZD' ? '9500.0000' : '61.2500',
  createdAt, createdBy: { id: 1, label: 'Propriétaire' }, supersedes: null, supersededAt: null, ...extra,
})
const products: DashboardProduct[] = [
  { id: 1, name: 'Bague', pricingMethod: 'calculated' },
  { id: 2, name: 'Collier', pricingMethod: 'fixed' },
  { id: 3, name: 'Bracelet', pricingMethod: 'calculated' },
]
const v1Draft = (id: number) => ({ id, productId: 1, revision: 1 })
const v2Draft = (id: number) => ({ id, productId: 1, revision: 1, pricingEngine: R29_ENGINE_ID })
const latestCalculated = { pricingMethod: 'calculated', calculatedPriceMinor: null, calculatedActivation: null, updatedAt: '2026-11-20T00:00:00.000Z' }
// An engine v1 readiness for one current draft whose checks are given; the approval is its state, or the whole approval.
const assessed = (checks: object[], approval: string | object = 'none') => ({ kind: 'assessed', earlier: [], current: { checks, approval: typeof approval === 'string' ? { state: approval } : approval } })
// An engine v2 readiness (readiness-v2.ts): checks without reasons, and whether the server reproduced the calculation.
const assessedV2 = (checks: object[], approval: string | object = 'none', verified = true) => ({ kind: 'assessed', current: { checks, verified, approval: typeof approval === 'string' ? { state: approval, live: null, staleReasons: [] } : approval } })
const stepsOf = async (list: DashboardProduct[]) => (await loadDashboardSignals(session, list, now)).calculated

beforeEach(() => {
  vi.resetAllMocks()
  mocks.quotes.mockResolvedValue([quote(1, 18, 'USD', '2026-11-10T12:00:00.000Z'), quote(2, 22, 'USD', '2026-11-19T12:00:00.000Z')])
  mocks.currency.mockResolvedValue({ currency: 'USD' })
  mocks.reference.mockResolvedValue({ profiles: [], rates: [], storeRules: null })
  for (const read of [mocks.drafts, mocks.reviews, mocks.acknowledgements, mocks.approvals, mocks.activations]) read.mockResolvedValue([])
  mocks.draft.mockResolvedValue(latestCalculated)
  mocks.published.mockResolvedValue(null)
  mocks.readiness.mockReturnValue({ kind: 'none' })
  mocks.readinessV2.mockReturnValue({ kind: 'none' })
  mocks.activation.mockReturnValue({ state: { kind: 'none' }, target: null })
  mocks.activationV2.mockReturnValue({ state: { kind: 'none' }, target: null })
  mocks.v1Accepted.mockReturnValue(true)
  mocks.library.mockResolvedValue([])
  mocks.collections.mockResolvedValue({ collections: [], products: [] })
  mocks.versions.mockResolvedValue({ docs: [] })
})

describe('dashboard signals', () => {
  it('lists only the active gold rates older than seven days, as warnings', async () => {
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.gold).toEqual({ ok: true, value: [{ karat: 18, currency: 'USD', age: 'il y a 10 jours' }] })
  })

  it('assesses every product holding a calculated-price draft, and names each next step from the readiness checks', async () => {
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 2 ? [] : [v1Draft(id)])
    const steps = new Map<number, ReturnType<typeof assessed> | { kind: string }>([
      // Only an overlap review and the below-basis acknowledgement are open: a review for the owner, not a fault.
      [1, assessed([{ id: 'making_overlap', outcome: 'blocked', reason: 'pending' }, { id: 'valuation_basis', outcome: 'owner_decision', reason: 'below' }, { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' }])],
      // A replaced gold rate: a blocker.
      [3, assessed([{ id: 'quote_current', outcome: 'blocked', reason: 'superseded' }, { id: 'making_overlap', outcome: 'blocked', reason: 'pending' }])],
    ])
    mocks.readiness.mockImplementation(({ productId }: { productId: number }) => steps.get(productId))
    const signals = await loadDashboardSignals(session, products, now)
    // Every product's draft history is read; the other six reads only for a product that holds a draft.
    expect(mocks.drafts.mock.calls.map(([, , id]) => id).sort()).toEqual([1, 2, 3])
    expect(mocks.approvals.mock.calls.map(([, , id]) => id).sort()).toEqual([1, 3])
    expect(signals.calculated).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'review' }, { id: 3, name: 'Bracelet', step: 'blocked' }] })
  })

  it('goes on to approval, activation and publication once nothing blocks, and leaves out a price on sale', async () => {
    mocks.drafts.mockResolvedValue([v1Draft(1)])
    const ready = [{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }, { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' }]
    const cases: [string, object, string | null][] = [
      ['none', { state: { kind: 'none' }, target: null }, 'approval'],
      ['approved', { state: { kind: 'none' }, target: { approvalId: 9 } }, 'activation'],
      ['approved', { state: { kind: 'draft' }, target: null }, 'publication'],
      ['approved', { state: { kind: 'draft_refused', reasons: ['quote'] }, target: null }, 'blocked'],
      // The latest version holds an activation of a replaced approval; the new approval can be activated.
      ['approved', { state: { kind: 'draft_refused', activation: { id: 2, approvalId: 2 }, reasons: ['approval_replaced'] }, target: { approvalId: 9 } }, 'activation'],
      ['approved', { state: { kind: 'on_sale', pending: false, notes: [] }, target: null }, null],
    ]
    for (const [approval, activation, step] of cases) {
      mocks.readiness.mockReturnValue(assessed(ready, approval))
      mocks.activation.mockReturnValue(activation)
      expect(await stepsOf([products[0]]), `${approval} ${JSON.stringify(activation)}`).toEqual({ ok: true, value: step ? [{ id: 1, name: 'Bague', step }] : [] })
    }
  })

  it('no pending approval for the price on sale whose approval is stale only through its own publication; every other case keeps its step', async () => {
    mocks.drafts.mockResolvedValue([v1Draft(1)])
    const ready = [{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }, { id: 'quote_current', outcome: 'satisfied', reason: 'current' }, { id: 'tax_confirmation', outcome: 'owner_decision', reason: 'at_approval' }]
    const quoteReplaced = [{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }, { id: 'quote_current', outcome: 'blocked', reason: 'superseded' }]
    const stale = (liveId: number, staleReasons: string[]) => ({ state: 'stale', live: { id: liveId }, staleReasons })
    const onSale = (approvalId: number, notes: string[] = []) => ({ state: { kind: 'on_sale', activation: { id: 1, approvalId }, pending: false, notes }, target: null })
    const cases: [string, object[], object, object, string | null][] = [
      // Bague Solène at Gate D: approval 1 bound « draft · fixed »; the main row sells activation 1 of approval 1.
      ['Solène, on sale', ready, stale(1, ['selling_price_changed']), onSale(1), null],
      // Any other stale reason, alone or with the publication, still asks for an approval.
      ['statement changed', ready, stale(1, ['selling_price_changed', 'statement_changed']), onSale(1), 'approval'],
      ['reviews changed', ready, stale(1, ['reviews_changed']), onSale(1), 'approval'],
      ['store currency', ready, stale(1, ['selling_price_changed', 'store_currency']), onSale(1), 'approval'],
      // Another approval than the one on sale (a correction), or none (a new draft revision): an approval is still due.
      ['another approval', ready, stale(2, ['selling_price_changed']), onSale(1, ['calculation_changed']), 'approval'],
      ['new draft revision', ready, { state: 'none', live: null, staleReasons: [] }, onSale(1, ['calculation_changed']), 'approval'],
      // Stale only through the publication, but nothing on sale from it: the approval is still due.
      ['refused in the draft', ready, stale(1, ['selling_price_changed']), { state: { kind: 'draft_refused', activation: { id: 1, approvalId: 1 }, reasons: ['selling_price_changed'] }, target: null }, 'approval'],
      ['nothing activated', ready, stale(1, ['selling_price_changed']), { state: { kind: 'none' }, target: null }, 'approval'],
      // A replaced gold rate blocks before any approval is read, as today.
      ['quote replaced', quoteReplaced, stale(1, ['selling_price_changed', 'quote_changed']), onSale(1, ['quote_replaced']), 'blocked'],
      // Approved, not activated; activated, not published: unchanged.
      ['approved, not activated', ready, { state: 'approved', live: { id: 1 }, staleReasons: [] }, { state: { kind: 'none' }, target: { approvalId: 1 } }, 'activation'],
      ['activated, not published', ready, { state: 'approved', live: { id: 1 }, staleReasons: [] }, { state: { kind: 'draft', activation: { id: 1, approvalId: 1 } }, target: null }, 'publication'],
    ]
    for (const [label, checks, approval, activation, step] of cases) {
      mocks.readiness.mockReturnValue(assessed(checks, approval))
      mocks.activation.mockReturnValue(activation)
      expect(await stepsOf([products[0]]), label).toEqual({ ok: true, value: step ? [{ id: 1, name: 'Bague', step }] : [] })
    }
  })

  it('lists the photos no piece uses and the collections without a published piece', async () => {
    mocks.library.mockResolvedValue([
      { id: 1, filename: 'a.jpg', state: 'unattached' }, { id: 2, filename: 'b.jpg', state: 'public' },
      { id: 3, filename: 'c.jpg', state: 'removed' }, { id: 4, filename: 'd.jpg', state: 'recent' }, { id: 5, filename: 'e.jpg', state: 'deleting' },
    ])
    mocks.collections.mockResolvedValue({ products: [], collections: [{ id: 7, nameFr: 'Mariage', publishedCount: 0 }, { id: 8, nameFr: 'Signature', publishedCount: 2 }] })
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.photos).toEqual({ ok: true, value: [{ id: 1, filename: 'a.jpg', state: 'unattached' }, { id: 3, filename: 'c.jpg', state: 'removed' }] })
    expect(signals.collections).toEqual({ ok: true, value: [{ id: 7, name: 'Mariage' }] })
  })

  it('merges the saved versions of the most recently changed products, newest first, with only what each version records', async () => {
    const many: DashboardProduct[] = Array.from({ length: ACTIVITY_LIMIT + 3 }, (_, index) => ({ id: index + 1, name: `P${index + 1}`, pricingMethod: 'fixed' }))
    // The row's own stamp may differ from the version's updatedAt; the feed orders and dates by the version's, the key
    // that orders the product list.
    const version = (id: number, at: string, status: string) => ({ id, updatedAt: '2026-11-21T00:00:00.000Z', version: { _status: status, updatedAt: at } })
    mocks.versions.mockImplementation(async (_session: unknown, id: number) => ({ docs: id === 1
      ? [version(30, '2026-11-20T10:00:00.000Z', 'published'), version(29, '2026-11-20T09:00:00.000Z', 'draft'), version(28, '2026-11-18T09:00:00.000Z', 'draft')]
      : id === 2 ? [version(20, '2026-11-20T09:30:00.000Z', 'draft')] : [] }))
    const signals = await loadDashboardSignals(session, many, now)
    // Only the first ACTIVITY_LIMIT products are read, twice ACTIVITY_LIMIT versions each (a draft save's two rows show
    // once), with the history page's read.
    expect(mocks.versions.mock.calls.map(([, id]) => id)).toEqual(many.slice(0, ACTIVITY_LIMIT).map((product) => product.id))
    for (const call of mocks.versions.mock.calls) expect(call[2]).toEqual({ limit: 2 * ACTIVITY_LIMIT, page: 1 })
    expect(signals.activity).toEqual({ ok: true, value: [
      { productId: 1, name: 'P1', versionId: 30, at: '2026-11-20T10:00:00.000Z', published: true },
      { productId: 2, name: 'P2', versionId: 20, at: '2026-11-20T09:30:00.000Z', published: false },
      { productId: 1, name: 'P1', versionId: 29, at: '2026-11-20T09:00:00.000Z', published: false },
      { productId: 1, name: 'P1', versionId: 28, at: '2026-11-18T09:00:00.000Z', published: false },
    ] })
  })

  it('lists a draft save once: its first row is left out, the outcome of the save stays, at display level only', async () => {
    const fields = { _status: 'draft', updatedAt: '2026-12-13T10:00:00.120Z', createdAt: '2026-11-01T00:00:00.000Z', name: 'Bague', images: [{ id: 'a', media: 5, altFr: 'x', altAr: 'y' }] }
    const row = (id: number, createdAt: string, version: object) => ({ id, parent: 1, createdAt, updatedAt: createdAt, version })
    const docs = [
      row(42, '2026-12-13T10:00:00.120Z', fields),
      row(41, '2026-12-13T10:00:00.118Z', { ...fields, updatedAt: '2026-12-13T10:00:00.118Z', images: [{ id: 'b', media: 5, altFr: 'x', altAr: 'y' }] }),
      row(40, '2026-12-13T09:00:00.000Z', { ...fields, name: 'Bague ancienne', updatedAt: '2026-12-13T09:00:00.000Z' }),
    ]
    mocks.versions.mockImplementation(async (_session: unknown, id: number) => ({ docs: id === 1 ? docs : [] }))
    const signals = await loadDashboardSignals(session, [{ id: 1, name: 'Bague', pricingMethod: 'fixed' }], now)
    expect(signals.activity).toEqual({ ok: true, value: [
      { productId: 1, name: 'Bague', versionId: 42, at: '2026-12-13T10:00:00.120Z', published: false },
      { productId: 1, name: 'Bague', versionId: 40, at: '2026-12-13T09:00:00.000Z', published: false },
    ] })
    expect(docs.map((entry) => entry.id)).toEqual([42, 41, 40])
  })

  it('reads the calculated prices of at most CALCULATED_BATCH products at once', async () => {
    const calculated: DashboardProduct[] = Array.from({ length: CALCULATED_BATCH * 2 + 1 }, (_, index) => ({ id: index + 1, name: `C${index + 1}`, pricingMethod: 'calculated' }))
    let inFlight = 0
    let peak = 0
    mocks.drafts.mockImplementation(async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((resolve) => setTimeout(resolve, 5)); inFlight--; return [] })
    const signals = await loadDashboardSignals(session, calculated, now)
    expect(signals.calculated.ok).toBe(true)
    expect(mocks.drafts).toHaveBeenCalledTimes(calculated.length)
    expect(peak).toBe(CALCULATED_BATCH)
  })

  it('reports a signal it cannot read as unavailable, without hiding the others', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.quotes.mockRejectedValue(new Error('down'))
    mocks.versions.mockRejectedValue(new Error('down'))
    mocks.library.mockResolvedValue([{ id: 1, filename: 'a.jpg', state: 'unattached' }])
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.gold).toEqual({ ok: false })
    expect(signals.calculated).toEqual({ ok: false })
    expect(signals.activity).toEqual({ ok: false })
    expect(signals.photos.ok).toBe(true)
    expect(signals.collections.ok).toBe(true)
    // The log names the failed signal and the error's kind, nothing of its content.
    expect(log.mock.calls.every(([message, kind]) => /^Manager dashboard .+ failed:$/.test(message) && kind === 'Error')).toBe(true)
    log.mockRestore()
  })
})

describe('the dashboard on the multi-currency pricing engine (any engine)', () => {
  it('warns of a stale rate in every currency, one row per (karat, currency) chain, in the order of « Cours de l’or »', async () => {
    mocks.quotes.mockResolvedValue([
      quote(1, 18, 'USD', '2026-11-10T12:00:00.000Z'),
      quote(2, 18, 'EUR', '2026-11-11T12:00:00.000Z'),
      quote(3, 22, 'EUR', '2026-11-19T12:00:00.000Z'),
      quote(4, 21, 'DZD', '2026-10-21T12:00:00.000Z'),
      // A replaced quote is never the active one: only its replacement's age counts.
      quote(5, 24, 'AED', '2026-10-01T12:00:00.000Z', { supersededAt: '2026-11-18T12:00:00.000Z' }),
      quote(6, 24, 'AED', '2026-11-18T12:00:00.000Z', { revision: 2, supersedes: 5 }),
    ])
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.gold).toEqual({ ok: true, value: [
      { karat: 18, currency: 'EUR', age: 'il y a 9 jours' },
      { karat: 21, currency: 'DZD', age: 'il y a 30 jours' },
      { karat: 18, currency: 'USD', age: 'il y a 10 jours' },
    ] })
  })

  it('shows an inconsistent quote history as unavailable, never as « Aucun cours périmé »', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Two active quotes in one (karat, currency) chain.
    mocks.quotes.mockResolvedValue([quote(1, 18, 'EUR', '2026-11-10T12:00:00.000Z'), quote(2, 18, 'EUR', '2026-11-11T12:00:00.000Z', { revision: 2, supersedes: 1 })])
    expect((await loadDashboardSignals(session, products, now)).gold).toEqual({ ok: false })
    log.mockRestore()
  })

  it('judges a history holding an engine v2 record by the any-engine evaluator, against the pricing reference, and an engine v1 history by engine v1 on the USD quotes', async () => {
    mocks.quotes.mockResolvedValue([quote(1, 18, 'USD', '2026-11-19T12:00:00.000Z'), quote(2, 18, 'EUR', '2026-11-19T12:00:00.000Z')])
    mocks.currency.mockResolvedValue({ currency: 'EUR' })
    mocks.reference.mockResolvedValue({ profiles: [{ id: 4, kind: 'official', label: 'BCE', deactivation: null }], rates: [], storeRules: null })
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 1 ? [v1Draft(11)] : id === 3 ? [v2Draft(31)] : [])
    mocks.readiness.mockReturnValue(assessed([{ id: 'quote_current', outcome: 'blocked', reason: 'superseded' }]))
    mocks.readinessV2.mockReturnValue(assessedV2([{ id: 'calculation_valid', outcome: 'satisfied' }]))
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.calculated).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'blocked' }, { id: 3, name: 'Bracelet', step: 'approval' }] })
    // Engine v1: product 1 only, with the USD legacy quote only (a stated quote is never read as USD).
    expect(mocks.readiness).toHaveBeenCalledTimes(1)
    expect(mocks.readiness.mock.calls[0][0]).toMatchObject({ productId: 1, storeCurrency: 'EUR', drafts: [v1Draft(11)] })
    expect(mocks.readiness.mock.calls[0][0].quotes.map((each: { id: number }) => each.id)).toEqual([1])
    // Engine v2: product 3 only, with the reference of every currency's quotes, the sources and the store currency.
    expect(mocks.readinessV2).toHaveBeenCalledTimes(1)
    const input = mocks.readinessV2.mock.calls[0][0]
    expect(input).toMatchObject({ productId: 3, drafts: [v2Draft(31)] })
    expect(input.reference.storeCurrency).toBe('EUR')
    expect(input.reference.quotes.map((each: { id: number }) => each.id)).toEqual([1, 2])
    expect(input.reference.profiles).toEqual([{ id: 4, kind: 'official', label: 'BCE', deactivated: false }])
    expect(input.digest('x')).toBe('digest')
    // Each shared read runs once per load, whatever the number of products.
    expect(mocks.reference).toHaveBeenCalledTimes(1)
    expect(mocks.currency).toHaveBeenCalledTimes(1)
  })

  it('regression: a mixed engine v1 and engine v2 history no longer fails the whole signal and is judged as one history', async () => {
    // Product 1: an engine v1 draft, then its engine v2 successor, its v1 acknowledgement and a v2 approval: what the
    // engine v1 readers refuse as « unreadable », which made the whole signal unavailable.
    const history = [v1Draft(11), { ...v2Draft(12), supersedes: 11 }]
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 1 ? history : id === 3 ? [v1Draft(31)] : [])
    mocks.acknowledgements.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 1 ? [{ id: 5, draftId: 11 }] : [])
    mocks.approvals.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 1 ? [{ id: 7, draftId: 12, pricingEngine: R29_ENGINE_ID }] : [])
    mocks.readinessV2.mockReturnValue(assessedV2([{ id: 'making_overlap', outcome: 'blocked' }]))
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }]))
    const signals = await loadDashboardSignals(session, products, now)
    expect(signals.calculated).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'review' }, { id: 3, name: 'Bracelet', step: 'approval' }] })
    // The whole history goes to the any-engine evaluator, v1 records included; engine v1 judges product 3 only.
    expect(mocks.readinessV2.mock.calls[0][0]).toMatchObject({ productId: 1, drafts: history, acknowledgements: [{ id: 5, draftId: 11 }] })
    expect(mocks.readiness.mock.calls.map(([input]) => input.productId)).toEqual([3])
  })

  it('names the engine v2 next step by engine v1\'s rules', async () => {
    mocks.drafts.mockResolvedValue([v2Draft(1)])
    const ready = [{ id: 'calculation_valid', outcome: 'satisfied' }, { id: 'selling_price', outcome: 'warning' }, { id: 'making_overlap', outcome: 'recorded' }]
    const stale = (liveId: number, staleReasons: string[]) => ({ state: 'stale', live: { id: liveId }, staleReasons })
    const onSale = (approvalId: number) => ({ state: { kind: 'on_sale', activation: { id: 1, approvalId }, pending: false, notes: [] }, target: null })
    const none = { state: { kind: 'none' }, target: null }
    const cases: [string, object, object, string | null][] = [
      ['an overlap review open on a reproduced calculation', assessedV2([{ id: 'making_overlap', outcome: 'blocked' }]), none, 'review'],
      ['the acknowledgement to record', assessedV2([{ id: 'valuation_basis', outcome: 'owner_decision' }, { id: 'making_overlap', outcome: 'blocked' }]), none, 'review'],
      ['reviews of a calculation not reproduced', assessedV2([{ id: 'server_reproduction', outcome: 'blocked' }, { id: 'making_overlap', outcome: 'blocked' }], 'none', false), none, 'blocked'],
      ['an overlap left open, not reproduced', assessedV2([{ id: 'making_overlap', outcome: 'blocked' }], 'none', false), none, 'blocked'],
      ['a replaced exchange rate', assessedV2([{ id: 'rate_current', outcome: 'blocked' }, { id: 'making_overlap', outcome: 'blocked' }]), none, 'blocked'],
      ['an outdated acknowledgement', assessedV2([{ id: 'valuation_basis', outcome: 'blocked' }]), none, 'blocked'],
      ['an inconsistent history', { kind: 'unverifiable', history: 'decisions' }, none, 'blocked'],
      ['no current draft', { kind: 'none' }, none, null],
      ['ready, no approval', assessedV2(ready), none, 'approval'],
      ['approved, to activate', assessedV2(ready, { state: 'approved', live: { id: 1 }, staleReasons: [] }), { state: { kind: 'none' }, target: { approvalId: 1 } }, 'activation'],
      ['activated, to publish', assessedV2(ready, { state: 'approved', live: { id: 1 }, staleReasons: [] }), { state: { kind: 'draft', activation: { id: 1, approvalId: 1 } }, target: null }, 'publication'],
      ['activated, refused', assessedV2(ready, { state: 'approved', live: { id: 1 }, staleReasons: [] }), { state: { kind: 'draft_refused', activation: { id: 1, approvalId: 1 }, reasons: ['rate_changed'] }, target: null }, 'blocked'],
      ['approved again after an older activation, to activate', assessedV2(ready, { state: 'approved', live: { id: 9 }, staleReasons: [] }), { state: { kind: 'draft_refused', activation: { id: 2, approvalId: 2 }, reasons: ['approval_replaced'] }, target: { approvalId: 9 } }, 'activation'],
      ['on sale, stale only through its publication', assessedV2(ready, stale(1, ['selling_price_changed'])), onSale(1), null],
      ['on sale, the exchange rate replaced since', assessedV2(ready, stale(1, ['selling_price_changed', 'rate_changed'])), onSale(1), 'approval'],
    ]
    for (const [label, readiness, activation, step] of cases) {
      mocks.readinessV2.mockReturnValue(readiness)
      mocks.activationV2.mockReturnValue(activation)
      expect(await stepsOf([products[0]]), label).toEqual({ ok: true, value: step ? [{ id: 1, name: 'Bague', step }] : [] })
    }
    expect(mocks.readiness).not.toHaveBeenCalled()
    expect(mocks.activation).not.toHaveBeenCalled()
  })

  it('shows one product it cannot read as unavailable; the others keep their step', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => { if (id === 1) throw new Error('down'); return id === 3 ? [v1Draft(31)] : [] })
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }]))
    expect(await stepsOf(products)).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'unavailable' }, { id: 3, name: 'Bracelet', step: 'approval' }] })
    expect(log.mock.calls.every(([message, kind]) => /^Manager dashboard .+ failed:$/.test(message) && kind === 'Error')).toBe(true)
    // Every product failed: the signal itself is unavailable.
    mocks.drafts.mockRejectedValue(new Error('down'))
    expect(await stepsOf(products)).toEqual({ ok: false })
    log.mockRestore()
  })

  it('reads the pricing reference only for a history holding an engine v2 record; its failure leaves engine v1 products assessed', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 3 ? [v1Draft(31)] : [])
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }]))
    await stepsOf(products)
    expect(mocks.reference).not.toHaveBeenCalled()

    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 1 ? [v2Draft(11)] : id === 3 ? [v1Draft(31)] : [])
    mocks.reference.mockRejectedValue(new Error('down'))
    expect(await stepsOf(products)).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'unavailable' }, { id: 3, name: 'Bracelet', step: 'approval' }] })
    log.mockRestore()
  })

  it('includes the first calculated price of a product still sold at a fixed or custom price, never one whose calculated price was activated before', async () => {
    mocks.draft.mockImplementation(async (_session: unknown, id: number) => id === 2 ? { ...latestCalculated, pricingMethod: 'fixed' } : latestCalculated)
    mocks.drafts.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 2 ? [v2Draft(21)] : [])
    mocks.readinessV2.mockReturnValue(assessedV2([{ id: 'calculation_valid', outcome: 'satisfied' }], { state: 'approved', live: { id: 4 }, staleReasons: [] }))
    mocks.activationV2.mockReturnValue({ state: { kind: 'none' }, target: { approvalId: 4 } })
    expect(await stepsOf(products)).toEqual({ ok: true, value: [{ id: 2, name: 'Collier', step: 'activation' }] })
    // Once one of its calculated prices was activated, the fixed price is the owner's choice: nothing to list.
    mocks.activations.mockImplementation(async (_db: unknown, _user: unknown, id: number) => id === 2 ? [{ id: 9, approvalId: 3 }] : [])
    expect(await stepsOf(products)).toEqual({ ok: true, value: [] })
  })

  it('M9R-2: re-pricing a price on sale, « À publier » once the new approval is activated, on either engine', async () => {
    // The main row sells activation 1 (approval 1); the latest version holds activation 2 (approval 2), still unpublished.
    const onSalePending = { state: { kind: 'on_sale', activation: { id: 1, approvalId: 1 }, pending: true, notes: ['calculation_changed'] }, target: null }
    const approvedV2 = (liveId: number) => assessedV2([{ id: 'calculation_valid', outcome: 'satisfied' }], { state: 'approved', live: { id: liveId }, staleReasons: [] })
    mocks.activations.mockResolvedValue([{ id: 1, approvalId: 1 }, { id: 2, approvalId: 2 }])
    mocks.drafts.mockResolvedValue([v2Draft(1)])
    const cases: [string, unknown, object, object, string | null][] = [
      ['the latest version names the activation of the live approval', { id: 2 }, approvedV2(2), onSalePending, 'publication'],
      ['the same, the activation stored as its id', 2, approvedV2(2), onSalePending, 'publication'],
      ['a newer revision approved since: activate it first', { id: 2 }, approvedV2(3), { ...onSalePending, target: { approvalId: 3 } }, 'activation'],
      ['a newer revision approved, its activation not offered', { id: 2 }, approvedV2(3), onSalePending, null],
      ['the latest version names no activation', null, approvedV2(2), onSalePending, null],
      ['published: the main row sells the activation of the live approval', { id: 2 }, approvedV2(2), { state: { kind: 'on_sale', activation: { id: 2, approvalId: 2 }, pending: false, notes: [] }, target: null }, null],
    ]
    for (const [label, calculatedActivation, readiness, activation, step] of cases) {
      mocks.draft.mockResolvedValue({ ...latestCalculated, calculatedActivation })
      mocks.readinessV2.mockReturnValue(readiness)
      mocks.activationV2.mockReturnValue(activation)
      expect(await stepsOf([products[0]]), label).toEqual({ ok: true, value: step ? [{ id: 1, name: 'Bague', step }] : [] })
    }
    // Engine v1, by the same rule.
    mocks.drafts.mockResolvedValue([v1Draft(1)])
    mocks.draft.mockResolvedValue({ ...latestCalculated, calculatedActivation: { id: 2 } })
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }], { state: 'approved', live: { id: 2 }, staleReasons: [] }))
    mocks.activation.mockReturnValue(onSalePending)
    expect(await stepsOf([products[0]])).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'publication' }] })
  })

  it('when engine v1 no longer receives new approvals, a v1 price not on sale is blocked, never « Approbation à donner »', async () => {
    mocks.drafts.mockResolvedValue([v1Draft(1)])
    mocks.v1Accepted.mockReturnValue(false)
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }]))
    expect(await stepsOf([products[0]])).toEqual({ ok: true, value: [{ id: 1, name: 'Bague', step: 'blocked' }] })
    mocks.readiness.mockReturnValue(assessed([{ id: 'calculation_valid', outcome: 'satisfied', reason: 'accepted' }], { state: 'stale', live: { id: 1 }, staleReasons: ['selling_price_changed'] }))
    mocks.activation.mockReturnValue({ state: { kind: 'on_sale', activation: { id: 1, approvalId: 1 }, pending: false, notes: [] }, target: null })
    expect(await stepsOf([products[0]])).toEqual({ ok: true, value: [] })
  })
})
