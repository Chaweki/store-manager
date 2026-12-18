'use client'

import { useRouter } from 'next/navigation'

import type { RegistryCurrency } from '@/domain/currency-registry'

import { submitGoldQuote } from './gold-quote-requests'
import type { GoldCurrencyGroupView } from './gold/gold-chains'
import { GoldQuoteSettings } from './GoldQuoteSettings'

/**
 * The live gold-rate screen: the chains read on the server, the instant they were read (for freshness), the currencies
 * whose quotes may be written (page.tsx), the Manager route (gold-quote-requests.ts; no password, no nonce), and the
 * page's data read again after a save or a conflict (router.refresh).
 */
export function GoldQuoteManager({ groups, now, writableCurrencies }: { groups: readonly GoldCurrencyGroupView[]; now: string; writableCurrencies: readonly RegistryCurrency[] }) {
  const router = useRouter()
  return <GoldQuoteSettings groups={groups} now={now} writableCurrencies={writableCurrencies} submit={(request) => submitGoldQuote(request)} onRefresh={() => router.refresh()} />
}
