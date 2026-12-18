// GET /manager/api/pricing/impact/usage with the session and the loader mocked: the impact route's posture
// (another site refused before the session, the owner session, the strict query, the read, no-store, a failure logged by
// error name only).
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), log: vi.fn(), load: vi.fn() }))
vi.mock('@/cms/manager-route', () => ({ checkedOwnerSession: mocks.session, jsonError: (error: string, status: number) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } }) }))
vi.mock('@/cms/manager-logger', () => ({ managerLogger: () => ({ error: mocks.log }) }))
vi.mock('@/cms/pricing-impact', () => ({ loadDeactivationUsage: mocks.load }))
import { GET } from './route'
import { USAGE_MAX_SOURCES } from '@/components/manager/pricing/usage-contract'

const db = { name: 'fictional-manager-database' }
const user = { id: 7, collection: 'users', role: 'owner', active: true }
const usage = [{ profileId: 4, total: 2 }, { profileId: 9, total: 0 }]

const get = (query: string, headers: Record<string, string> = {}): NextRequest => new NextRequest(`http://127.0.0.1:3420/manager/api/pricing/impact/usage${query}`, { method: 'GET', headers })

async function answer(response: Response) {
  return { status: response.status, body: await response.json() as Record<string, unknown>, cache: response.headers.get('cache-control') }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({ db, user })
  mocks.load.mockResolvedValue(usage)
})

describe('usage route', () => {
  it('answers one count per asked source, in the asked order, read once for the session, no-store', async () => {
    expect(await answer(await GET(get('?profile=4&profile=9')))).toEqual({ status: 200, body: { status: 'ok', usage }, cache: 'no-store' })
    expect(mocks.load).toHaveBeenCalledTimes(1)
    expect(mocks.load).toHaveBeenCalledWith({ db, user }, [4, 9], expect.any(AbortSignal))
  })

  it('refuses a request another site starts, before the session; same-origin passes', async () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      expect(await answer(await GET(get('?profile=4', { 'sec-fetch-site': site }))), site).toEqual({ status: 403, body: { error: 'Invalid origin' }, cache: 'no-store' })
    }
    expect(mocks.session).not.toHaveBeenCalled()
    expect((await GET(get('?profile=4', { 'sec-fetch-site': 'same-origin' }))).status).toBe(200)
  })

  it('refuses any other query with 400 invalid and no read', async () => {
    const tooMany = Array.from({ length: USAGE_MAX_SOURCES + 1 }, (_, index) => `profile=${index + 1}`).join('&')
    for (const query of ['', '?profile=', '?profile=0', '?profile=-1', '?profile=1.5', '?profile=04', '?profile=2147483648', '?profile=4&profile=4', '?profile=4&lang=fr', '?change=deactivation&profile=4', `?${tooMany}`]) {
      expect(await answer(await GET(get(query))), query).toEqual({ status: 400, body: { status: 'invalid' }, cache: 'no-store' })
    }
    expect(mocks.load).not.toHaveBeenCalled()
  })

  it('asks for the owner session first (401, or the session check’s own answer)', async () => {
    mocks.session.mockResolvedValueOnce(null)
    expect(await answer(await GET(get('?profile=4')))).toEqual({ status: 401, body: { error: 'Sign in as the owner' }, cache: 'no-store' })
    mocks.session.mockResolvedValueOnce(Response.json({ error: 'paused' }, { status: 503 }))
    expect((await GET(get('?profile=4'))).status).toBe(503)
    expect(mocks.load).not.toHaveBeenCalled()
  })

  it('answers unavailable on a failed read, logged by error name only; an aborted read is not logged', async () => {
    const failure = new Error('relation "x" does not exist: SELECT secret')
    failure.name = 'NativeOperationError'
    mocks.load.mockRejectedValueOnce(failure)
    expect(await answer(await GET(get('?profile=4')))).toEqual({ status: 503, body: { status: 'unavailable' }, cache: 'no-store' })
    expect(mocks.log).toHaveBeenCalledWith({ errorName: 'NativeOperationError' }, 'Manager pricing usage read failed')
    mocks.load.mockRejectedValueOnce(new TypeError('boom'))
    expect((await GET(get('?profile=4'))).status).toBe(500)
    const controller = new AbortController()
    controller.abort()
    mocks.log.mockClear()
    mocks.load.mockRejectedValueOnce(new Error('aborted'))
    await GET(new NextRequest('http://127.0.0.1:3420/manager/api/pricing/impact/usage?profile=4', { method: 'GET', signal: controller.signal }))
    expect(mocks.log).not.toHaveBeenCalled()
  })
})
