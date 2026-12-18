// GET /manager/api/pricing/impact with the session and the loader mocked: the owner session first, then
// the strict query, then the read; fixed answers, `no-store`, and a failure logged by error name only. The core is
// covered by src/server/modules/pricing-reference/impact.test.ts.
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), log: vi.fn(), load: vi.fn() }))
vi.mock('@/cms/manager-route', () => ({ checkedOwnerSession: mocks.session, jsonError: (error: string, status: number) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } }) }))
vi.mock('@/cms/manager-logger', () => ({ managerLogger: () => ({ error: mocks.log }) }))
vi.mock('@/cms/pricing-impact', () => ({ loadPricingImpact: mocks.load }))
import { GET } from './route'

const db = { name: 'fictional-manager-database' }
const user = { id: 7, collection: 'users', role: 'owner', active: true }
const items = [{ productId: 3, name: 'Bague Lune (fictive)', approvalId: 11, amountMinor: 4430000, currency: 'DZD' }]

const get = (query: string): NextRequest => new NextRequest(`http://127.0.0.1:3420/manager/api/pricing/impact${query}`, { method: 'GET' })

async function answer(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, unknown>, cache: response.headers.get('cache-control') }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({ db, user })
  mocks.load.mockResolvedValue({ total: 1, items })
})

describe('impact route', () => {
  it('answers the affected approvals of each change kind, read for the session, no-store', async () => {
    const cases: [string, unknown, string][] = [
      ['?change=quote&karat=18&currency=EUR', { kind: 'quote', karat: 18, currency: 'EUR' }, 'fr'],
      ['?change=rate&profile=4&base=EUR&quote=DZD&lang=ar', { kind: 'rate', profileId: 4, base: 'EUR', quote: 'DZD' }, 'ar'],
      ['?change=deactivation&profile=4&lang=fr', { kind: 'deactivation', profileId: 4 }, 'fr'],
      ['?change=deactivation&profile=4&lang=en', { kind: 'deactivation', profileId: 4 }, 'en'],
      ['?change=rounding&currency=DZD&increment=100000', { kind: 'rounding', currency: 'DZD', increment: 100000 }, 'fr'],
    ]
    for (const [query, change, language] of cases) {
      mocks.load.mockClear()
      expect(await answer(await GET(get(query))), query).toEqual({ status: 200, body: { status: 'ok', total: 1, items }, cache: 'no-store' })
      expect(mocks.load).toHaveBeenCalledWith({ db, user }, change, language, expect.any(AbortSignal))
    }
  })

  it('refuses a request a browser marks as coming from another site, before the session; same-origin passes', async () => {
    const from = (site: string) => new NextRequest('http://127.0.0.1:3420/manager/api/pricing/impact?change=quote&karat=18&currency=EUR', { method: 'GET', headers: { 'sec-fetch-site': site } })
    for (const site of ['cross-site', 'same-site', 'none']) {
      expect(await answer(await GET(from(site))), site).toEqual({ status: 403, body: { error: 'Invalid origin' }, cache: 'no-store' })
    }
    expect(mocks.session).not.toHaveBeenCalled()
    expect(mocks.load).not.toHaveBeenCalled()
    expect((await GET(from('same-origin'))).status).toBe(200)
  })

  it('hands the request’s abort signal to the loader, so an abandoned read stops', async () => {
    const controller = new AbortController()
    const request = new NextRequest('http://127.0.0.1:3420/manager/api/pricing/impact?change=deactivation&profile=4', { method: 'GET', signal: controller.signal })
    await GET(request)
    const signal = mocks.load.mock.calls[0][3] as AbortSignal
    expect(signal.aborted).toBe(false)
    controller.abort()
    expect(signal.aborted).toBe(true)
  })

  it('refuses a query that is not exactly one change, with 400 invalid and no read', async () => {
    for (const query of [
      '', '?change=quote', '?change=quote&karat=19&currency=EUR', '?change=quote&karat=18&currency=GBP', '?change=quote&karat=018&currency=EUR',
      '?change=quote&karat=18&currency=EUR&currency=EUR', '?change=quote&karat=18&currency=EUR&profile=1', '?change=quote&karat=18&currency=eur',
      '?change=rate&profile=4&base=EUR&quote=EUR', '?change=rate&profile=0&base=EUR&quote=DZD', '?change=rate&profile=2147483648&base=EUR&quote=DZD',
      '?change=deactivation&profile=-1', '?change=deactivation&profile=1.5', '?change=rounding&currency=DZD&increment=0',
      '?change=rounding&currency=DZD&increment=1000001', '?change=rounding&currency=DZD&increment=1e3', '?change=quote&karat=18&currency=EUR&lang=de',
      '?change=publish&karat=18',
    ]) {
      expect(await answer(await GET(get(query))), query).toEqual({ status: 400, body: { status: 'invalid' }, cache: 'no-store' })
    }
    expect(mocks.load).not.toHaveBeenCalled()
  })

  it('asks for the owner session before anything else (401, or the session check’s own answer)', async () => {
    mocks.session.mockResolvedValueOnce(null)
    expect(await answer(await GET(get('?change=quote&karat=18&currency=EUR')))).toEqual({ status: 401, body: { error: 'Sign in as the owner' }, cache: 'no-store' })
    mocks.session.mockResolvedValueOnce(Response.json({ error: 'The Manager is temporarily unavailable. Please try again.' }, { status: 500 }))
    expect((await GET(get('?change=quote&karat=18&currency=EUR'))).status).toBe(500)
    mocks.session.mockResolvedValueOnce(null)
    expect((await GET(get('?change=nonsense'))).status).toBe(401)
    expect(mocks.load).not.toHaveBeenCalled()
  })

  it('answers unavailable when a read fails, logging the error name only', async () => {
    const secret = 'S4B-IMPACT-SYNTHETIC-MARKER'
    const native = Object.assign(new Error(`select ${secret}`), { name: 'NativeOperationError', detail: secret })
    mocks.load.mockRejectedValueOnce(native)
    expect(await answer(await GET(get('?change=deactivation&profile=4')))).toEqual({ status: 503, body: { status: 'unavailable' }, cache: 'no-store' })
    mocks.load.mockRejectedValueOnce(new RangeError(secret))
    expect(await answer(await GET(get('?change=deactivation&profile=4')))).toEqual({ status: 500, body: { status: 'unavailable' }, cache: 'no-store' })
    expect(mocks.log.mock.calls).toEqual([[{ errorName: 'NativeOperationError' }, 'Manager pricing impact read failed'], [{ errorName: 'RangeError' }, 'Manager pricing impact read failed']])
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain(secret)
  })

  it('does not log a read its client abandoned; a read that fails while the client waits is still logged', async () => {
    const controller = new AbortController()
    const request = new NextRequest('http://127.0.0.1:3420/manager/api/pricing/impact?change=deactivation&profile=4', { method: 'GET', signal: controller.signal })
    mocks.load.mockImplementationOnce(async () => {
      controller.abort()
      throw new DOMException('This operation was aborted', 'AbortError')
    })
    expect(await answer(await GET(request))).toEqual({ status: 500, body: { status: 'unavailable' }, cache: 'no-store' })
    expect(mocks.log).not.toHaveBeenCalled()
    mocks.load.mockRejectedValueOnce(new DOMException('This operation was aborted', 'AbortError'))
    expect((await GET(get('?change=deactivation&profile=4'))).status).toBe(500)
    expect(mocks.log.mock.calls).toEqual([[{ errorName: 'AbortError' }, 'Manager pricing impact read failed']])
  })
})
