'use client'

import { useCallback, useEffect, useState } from 'react'

import { useManagerLanguage } from '../useManagerLanguage'
import { IMPACT_PATH, impactQueryOf, isImpactChange, readImpactAnswer, type ImpactChange, type ImpactItem } from './impact-contract'

// The browser side of the impact read: one GET per proposed change, never blocking.
// - The request starts when the dialog shows the change (`change` not null) and is aborted when the change, the
//   interface language or the component goes away: one request at a time, and a late answer never lands.
// - A failure of any kind (network, status, a body that is not exactly an `ok` answer) or an answer slower than
//   IMPACT_TIMEOUT_MS reads as `unavailable`; `retry` asks again. Nothing here ever disables or delays the write.

export type AffectedApprovalsState =
  /** No change to preview yet (for example, a step that is not valid). */
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'ok'; readonly total: number; readonly items: readonly ImpactItem[] }
  | { readonly status: 'unavailable' }

type Settled = Extract<AffectedApprovalsState, { readonly status: 'ok' | 'unavailable' }>

/** How long the list waits before it reads as unavailable (« dépasse le délai »). */
export const IMPACT_TIMEOUT_MS = 10_000

const UNAVAILABLE: Settled = { status: 'unavailable' }

/** One GET of the impact route; never throws: every failure, an abort included, is `unavailable`. */
export async function fetchAffectedApprovals(query: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Settled> {
  try {
    const response = await fetcher(`${IMPACT_PATH}?${query}`, { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' }, signal })
    if (response.status !== 200) return UNAVAILABLE
    const answer = readImpactAnswer(await response.json())
    return answer ? { status: 'ok', total: answer.total, items: answer.items } : UNAVAILABLE
  } catch {
    return UNAVAILABLE
  }
}

/**
 * The approvals `change` would make stale, as the impact route answers them, in the interface language's names.
 * `change` null (or not a valid change) asks nothing. A new change, a language switch or `retry` asks again.
 */
export function useAffectedApprovals(change: ImpactChange | null): { readonly state: AffectedApprovalsState; readonly retry: () => void } {
  const language = useManagerLanguage()
  const query = change !== null && isImpactChange(change) ? impactQueryOf(change, language) : null
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ readonly key: string; readonly settled: Settled } | null>(null)
  const key = query === null ? null : `${attempt}:${query}`

  useEffect(() => {
    if (query === null) return
    const asked = `${attempt}:${query}`
    const controller = new AbortController()
    let current = true
    const timer = setTimeout(() => controller.abort(), IMPACT_TIMEOUT_MS)
    void fetchAffectedApprovals(query, controller.signal).then((settled) => {
      clearTimeout(timer)
      if (current) setResult({ key: asked, settled })
    })
    return () => {
      current = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, attempt])

  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  const state: AffectedApprovalsState = key === null ? { status: 'idle' } : result?.key === key ? result.settled : { status: 'loading' }
  return { state, retry }
}
