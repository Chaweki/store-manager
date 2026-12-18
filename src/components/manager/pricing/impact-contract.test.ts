// The impact read's wire contract and the browser's fetch: the query is built and parsed back exactly,
// anything else is refused; the answer is read strictly; every failure of the fetch reads as « unavailable ».
import { describe, expect, it, vi } from 'vitest'

import { IMPACT_LIMIT, IMPACT_PATH, impactQueryOf, isImpactChange, parseImpactQuery, readImpactAnswer, type ImpactChange } from './impact-contract'
import { fetchAffectedApprovals } from './useAffectedApprovals'

const CHANGES: readonly ImpactChange[] = [
  { kind: 'quote', karat: 18, currency: 'EUR' },
  { kind: 'quote', karat: 24, currency: 'DZD' },
  { kind: 'rate', profileId: 4, base: 'EUR', quote: 'DZD' },
  { kind: 'deactivation', profileId: 2_147_483_647 },
  { kind: 'rounding', currency: 'DZD', increment: 100000 },
  { kind: 'rounding', currency: 'EUR', increment: 1 },
]

const item = (productId: number) => ({ productId, name: `Bijou ${productId} (fictif)`, approvalId: productId * 10, amountMinor: 4430000, currency: 'DZD' })

describe('impact query', () => {
  it('parses back every change it builds, in each interface language', () => {
    for (const change of CHANGES) {
      expect(isImpactChange(change)).toBe(true)
      for (const language of ['en', 'fr', 'ar'] as const) expect(parseImpactQuery(new URLSearchParams(impactQueryOf(change, language)))).toEqual({ change, language })
    }
    expect(impactQueryOf({ kind: 'rate', profileId: 4, base: 'EUR', quote: 'DZD' }, 'ar')).toBe('change=rate&profile=4&base=EUR&quote=DZD&lang=ar')
    expect(parseImpactQuery(new URLSearchParams('change=deactivation&profile=4'))).toEqual({ change: { kind: 'deactivation', profileId: 4 }, language: 'fr' })
  })

  it('refuses a change out of its domain before asking', () => {
    for (const change of [
      { kind: 'quote', karat: 14, currency: 'EUR' },
      { kind: 'quote', karat: 18, currency: 'XXX' },
      { kind: 'rate', profileId: 0, base: 'EUR', quote: 'DZD' },
      { kind: 'rate', profileId: 4, base: 'EUR', quote: 'EUR' },
      { kind: 'deactivation', profileId: 2_147_483_648 },
      { kind: 'rounding', currency: 'DZD', increment: 0 },
      { kind: 'rounding', currency: 'DZD', increment: 1.5 },
      { kind: 'rounding', currency: 'DZD', increment: 10 ** 15 },
      { kind: 'other' },
    ] as unknown as ImpactChange[]) expect(isImpactChange(change), JSON.stringify(change)).toBe(false)
  })

  it('refuses any query that is not exactly one change, never normalizing it', () => {
    for (const query of [
      '', 'change=quote', 'change=Quote&karat=18&currency=EUR', 'change=quote&karat=018&currency=EUR', 'change=quote&karat=18&currency=eur',
      'change=quote&karat=18&currency=EUR&currency=EUR', 'change=quote&karat=18&currency=EUR&profile=4', 'change=quote&karat=18&currency=EUR&lang=de',
      'change=rate&profile=04&base=EUR&quote=DZD', 'change=rate&profile=4&base=DZD&quote=DZD', 'change=rate&profile=4&base=EUR',
      'change=deactivation&profile=2147483648', 'change=deactivation&profile=-1', 'change=deactivation&profile=4&lang=ar&lang=ar',
      'change=rounding&currency=DZD&increment=0', 'change=rounding&currency=DZD&increment=1e5', 'change=rounding&currency=DZD&increment= 100',
      'change=rounding&currency=EUR&increment=99999999999999999', 'change=toString&profile=4', 'change=__proto__',
    ]) expect(parseImpactQuery(new URLSearchParams(query)), query).toBeNull()
  })
})

describe('impact answer', () => {
  it('reads an ok answer, the full count beyond the cap included', () => {
    expect(readImpactAnswer({ status: 'ok', total: 0, items: [] })).toEqual({ status: 'ok', total: 0, items: [] })
    expect(readImpactAnswer({ status: 'ok', total: 2, items: [item(1), item(2)] })).toEqual({ status: 'ok', total: 2, items: [item(1), item(2)] })
    const capped = Array.from({ length: IMPACT_LIMIT }, (_, index) => item(index + 1))
    expect(readImpactAnswer({ status: 'ok', total: 205, items: capped })?.total).toBe(205)
  })

  it('refuses anything else', () => {
    for (const value of [
      null, [], 'ok', { status: 'unavailable' }, { status: 'ok', total: 1 }, { status: 'ok', total: 0, items: [item(1)] },
      { status: 'ok', total: 3, items: [item(1)] }, { status: 'ok', total: 1.5, items: [] },
      { status: 'ok', total: IMPACT_LIMIT + 1, items: Array.from({ length: IMPACT_LIMIT + 1 }, (_, index) => item(index + 1)) },
      { status: 'ok', total: 1, items: [{ ...item(1), name: '  ' }] }, { status: 'ok', total: 1, items: [{ ...item(1), amountMinor: -1 }] },
      { status: 'ok', total: 1, items: [{ ...item(1), amountMinor: '4430000' }] }, { status: 'ok', total: 1, items: [{ ...item(1), currency: 'XXX' }] },
      { status: 'ok', total: 1, items: [{ ...item(1), approvalId: 0 }] }, { status: 'ok', total: 1, items: [null] },
    ]) expect(readImpactAnswer(value), JSON.stringify(value)).toBeNull()
  })
})

describe('impact fetch', () => {
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

  it('asks the route once, with the query, no cache and the signal', async () => {
    const fetcher = answer(200, { status: 'ok', total: 1, items: [item(7)] })
    const signal = new AbortController().signal
    expect(await fetchAffectedApprovals('change=deactivation&profile=4&lang=fr', signal, fetcher)).toEqual({ status: 'ok', total: 1, items: [item(7)] })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(`${IMPACT_PATH}?change=deactivation&profile=4&lang=fr`, expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'same-origin', signal }))
  })

  it('reads every failure as unavailable, never throwing', async () => {
    const signal = new AbortController().signal
    for (const fetcher of [
      answer(401, { error: 'Sign in as the owner' }), answer(400, { status: 'invalid' }), answer(503, { status: 'unavailable' }),
      answer(200, { status: 'ok', total: 1, items: [] }), vi.fn(async () => new Response('<html>', { status: 200 })),
      vi.fn(async () => { throw new TypeError('Failed to fetch') }), vi.fn(async () => { throw new DOMException('The operation was aborted.', 'AbortError') }),
    ]) expect(await fetchAffectedApprovals('change=deactivation&profile=4&lang=fr', signal, fetcher)).toEqual({ status: 'unavailable' })
  })
})
