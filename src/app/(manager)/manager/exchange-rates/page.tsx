import Link from 'next/link'
import { redirect } from 'next/navigation'

import { readPricingReferenceHistory } from '@/cms/pricing-reference-writes'
import { databaseAuthority } from '@/cms/runtime-boundary'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { T } from '@/components/manager/i18n/T'
import { ExchangeRates } from '@/components/manager/reference/ExchangeRates'
import { rateSourcesOf, type RateSourceView } from '@/components/manager/reference/reference-view'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Taux de change · Maison Ondaine · Gestion', robots: { index: false, follow: false } }

const breadcrumbs = [{ label: 'Prix et or' }, { label: 'Taux de change' }]

type Session = NonNullable<Awaited<ReturnType<typeof ownerSession>>>

/**
 * The sources and their rates, through the existing reader (`readPricingReferenceHistory`: no new SQL). Null when
 * either read fails or the records disagree: the page then says so, and shows nothing it could not read.
 */
async function readSources({ db, user }: Session): Promise<RateSourceView[] | null> {
  try {
    const profiles = await readPricingReferenceHistory(db, user, 'profiles')
    const rates = await readPricingReferenceHistory(db, user, 'rates')
    if (!('profiles' in profiles) || !('rates' in rates)) return null
    return rateSourcesOf(profiles.profiles, rates.rates)
  } catch {
    return null
  }
}

// « Taux de change »: owner only. The writes run on V3 only; under any
// other authority the page is read only, so no form is offered that the routes would refuse (503).
export default async function ExchangeRatesPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const sources = await readSources(session)
  if (!sources) {
    console.error('Manager exchange rates query failed')
    return <ManagerShell section="exchange-rates" breadcrumbs={breadcrumbs}>
      <div role="alert"><h1><T>Taux de change indisponibles</T></h1><p><T>Impossible de charger les taux de change. Rien n’a été modifié.</T></p><Link href="/manager/exchange-rates"><T>Réessayer</T></Link></div>
    </ManagerShell>
  }
  return <ManagerShell section="exchange-rates" listPage breadcrumbs={breadcrumbs}>
    <ExchangeRates sources={sources} now={new Date().toISOString()} writable={databaseAuthority() === 'v3'} />
  </ManagerShell>
}
