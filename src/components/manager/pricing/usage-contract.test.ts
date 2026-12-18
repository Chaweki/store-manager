import { describe, expect, it, vi } from 'vitest'

import { USAGE_MAX_SOURCES, USAGE_PATH, parseUsageQuery, readUsageAnswer, usageQueryOf } from './usage-contract'
import { fetchSourceUsage } from './useSourceUsage'

describe('the pricing-impact usage contract', () => {
  it('writes and reads back the query of the page\'s sources, in their order', () => {
    const query = usageQueryOf([9, 4, 12])
    expect(query).toBe('profile=9&profile=4&profile=12')
    expect(parseUsageQuery(new URLSearchParams(query!))).toEqual([9, 4, 12])
  })

  it('asks for nothing it cannot ask for: no source, too many, duplicates, a non-id', () => {
    expect(usageQueryOf([])).toBeNull()
    expect(usageQueryOf(Array.from({ length: USAGE_MAX_SOURCES + 1 }, (_, index) => index + 1))).toBeNull()
    expect(usageQueryOf([4, 4])).toBeNull()
    expect(usageQueryOf([0])).toBeNull()
    expect(usageQueryOf([1.5])).toBeNull()
  })

  it('reads an answer only when it gives exactly one whole count per asked source, in order', () => {
    expect(readUsageAnswer({ status: 'ok', usage: [{ profileId: 4, total: 2 }, { profileId: 9, total: 0 }] }, [4, 9])).toEqual({ status: 'ok', usage: [{ profileId: 4, total: 2 }, { profileId: 9, total: 0 }] })
    for (const body of [
      null, [], { status: 'unavailable' }, { status: 'ok' }, { status: 'ok', usage: [{ profileId: 4, total: 2 }] },
      { status: 'ok', usage: [{ profileId: 9, total: 0 }, { profileId: 4, total: 2 }] }, { status: 'ok', usage: [{ profileId: 4, total: -1 }, { profileId: 9, total: 0 }] },
      { status: 'ok', usage: [{ profileId: 4, total: 1.5 }, { profileId: 9, total: 0 }] }, { status: 'ok', usage: [{ profileId: 4, total: '2' }, { profileId: 9, total: 0 }] },
    ]) expect(readUsageAnswer(body, [4, 9]), JSON.stringify(body)).toBeNull()
  })

  it('sends one GET for every source and reads each count; any failure reads as unavailable', async () => {
    const fetcher = vi.fn(async () => Response.json({ status: 'ok', usage: [{ profileId: 4, total: 3 }, { profileId: 9, total: 0 }] }))
    const settled = await fetchSourceUsage([4, 9], new AbortController().signal, fetcher as unknown as typeof fetch)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]).toEqual([`${USAGE_PATH}?profile=4&profile=9`, expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'same-origin' })])
    expect(settled).toEqual({ ok: true, totals: new Map([[4, 3], [9, 0]]) })
    for (const failing of [
      async () => Response.json({ status: 'unavailable' }, { status: 503 }),
      async () => new Response('not json', { status: 200 }),
      async () => { throw new DOMException('aborted', 'AbortError') },
    ]) expect(await fetchSourceUsage([4, 9], new AbortController().signal, failing as unknown as typeof fetch)).toEqual({ ok: false })
  })
})
