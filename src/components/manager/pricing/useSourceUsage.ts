'use client'

import { useEffect, useState } from 'react'

import { IMPACT_TIMEOUT_MS } from './useAffectedApprovals'
import { USAGE_PATH, readUsageAnswer, usageQueryOf } from './usage-contract'

// The browser side of the usage read: ONE GET for every active source of « Taux de change » (usage-contract.ts),
// where each source card used to send its own impact read. The same rules as useAffectedApprovals: never blocking, a
// failure of any kind or an answer slower than IMPACT_TIMEOUT_MS reads as `unavailable` for every source, a late answer
// never lands, and the read is aborted when the sources, their rates (`key`) or the component go away.

export type SourceUsageState =
  | { readonly status: 'loading' }
  | { readonly status: 'ok'; readonly total: number }
  | { readonly status: 'unavailable' }

type Settled = { readonly ok: true; readonly totals: ReadonlyMap<number, number> } | { readonly ok: false }

const UNAVAILABLE: Settled = { ok: false }

/** One GET of the usage route; never throws: every failure, an abort included, is unavailable. */
export async function fetchSourceUsage(profileIds: readonly number[], signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Settled> {
  const query = usageQueryOf(profileIds)
  if (query === null) return UNAVAILABLE
  try {
    const response = await fetcher(`${USAGE_PATH}?${query}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' }, signal })
    if (response.status !== 200) return UNAVAILABLE
    const answer = readUsageAnswer(await response.json(), profileIds)
    return answer ? { ok: true, totals: new Map(answer.usage.map((each) => [each.profileId, each.total])) } : UNAVAILABLE
  } catch {
    return UNAVAILABLE
  }
}

/**
 * The usage of each of `profileIds` (the page's active sources), read once. `key` changes when the sources' rates change
 * (a save refreshes the page's data), which asks again.
 */
export function useSourceUsage(profileIds: readonly number[], key: string): (profileId: number) => SourceUsageState {
  const ids = profileIds.join(',')
  const asked = `${ids}|${key}`
  const [result, setResult] = useState<{ readonly asked: string; readonly settled: Settled } | null>(null)

  useEffect(() => {
    if (ids === '') return
    const list = ids.split(',').map(Number)
    const controller = new AbortController()
    let current = true
    const timer = setTimeout(() => controller.abort(), IMPACT_TIMEOUT_MS)
    void fetchSourceUsage(list, controller.signal).then((settled) => {
      clearTimeout(timer)
      if (current) setResult({ asked: `${ids}|${key}`, settled })
    })
    return () => {
      current = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [ids, key])

  return (profileId) => {
    if (result?.asked !== asked) return { status: 'loading' }
    if (!result.settled.ok) return { status: 'unavailable' }
    const total = result.settled.totals.get(profileId)
    return total === undefined ? { status: 'unavailable' } : { status: 'ok', total }
  }
}
