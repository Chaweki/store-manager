import Link from 'next/link'
import { redirect } from 'next/navigation'

import { readGoldQuoteHistoryV2 } from '@/cms/gold-quotes'
import { databaseAuthority } from '@/cms/runtime-boundary'
import { ownerSession } from '@/cms/session'
import { GoldQuoteManager } from '@/components/manager/GoldQuoteManager'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { GOLD_QUOTE_CURRENCY_ORDER, goldQuoteGroupsOf, type GoldCurrencyGroupView } from '@/components/manager/gold/gold-chains'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { LEGACY_GOLD_QUOTE_CURRENCY } from '@/domain/gold-quote-v2'
import { T } from '@/components/manager/i18n/T'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Cours de l’or · Maison Ondaine · Gestion', robots: { index: false, follow: false } }

const breadcrumbs = [{ label: 'Prix et or' }, { label: 'Cours de l’or' }]

type Session = NonNullable<Awaited<ReturnType<typeof ownerSession>>>

/**
 * Every chain, in every currency, through the existing reader (`readGoldQuoteHistoryV2`: no new SQL). Null when the read
 * fails or the history breaks an invariant (a chain with no active quote or two): the page then says so, and shows
 * nothing it could not read.
 */
async function readGroups({ db, user }: Session): Promise<GoldCurrencyGroupView[] | null> {
  try {
    return goldQuoteGroupsOf(await readGoldQuoteHistoryV2(db, user))
  } catch {
    return null
  }
}

/**
 * The currencies whose quotes the page offers to write. V3 carries the multi-currency pricing: every currency. The V2
 * stack does not (multi-currency pricing runs on V3 only), so it keeps the legacy offer, the USD quote through the legacy
 * body. An unknown authority offers nothing.
 */
function writableCurrencies(): readonly RegistryCurrency[] {
  const authority = databaseAuthority()
  if (authority === 'v3') return GOLD_QUOTE_CURRENCY_ORDER
  return authority === 'v2' ? [LEGACY_GOLD_QUOTE_CURRENCY] : []
}

// « Cours de l’or », owner only; the legacy page offered the USD quote alone.
export default async function GoldRatesPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const groups = await readGroups(session)
  if (!groups) {
    console.error('Manager gold quote query failed')
    return <ManagerShell section="gold" breadcrumbs={breadcrumbs}>
      <div role="alert"><h1><T>Cours de l’or indisponibles</T></h1><p><T>Impossible de charger les cours. Rien n’a été modifié.</T></p><Link href="/manager/gold-rates"><T>Réessayer</T></Link></div>
    </ManagerShell>
  }
  return <ManagerShell section="gold" listPage breadcrumbs={breadcrumbs}>
    <GoldQuoteManager groups={groups} now={new Date().toISOString()} writableCurrencies={writableCurrencies()} />
  </ManagerShell>
}
