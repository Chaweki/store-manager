import Link from 'next/link'
import { redirect } from 'next/navigation'

import { readStoreCurrency } from '@/cms/native-reads'
import { readPricingReferenceHistory } from '@/cms/pricing-reference-writes'
import { databaseAuthority } from '@/cms/runtime-boundary'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { T } from '@/components/manager/i18n/T'
import { PriceRounding } from '@/components/manager/reference/PriceRounding'
import { roundingViewOf, type RoundingView } from '@/components/manager/reference/reference-view'
import { isRegistryCurrency } from '@/domain/currency-registry'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Arrondi des prix · Maison Ondaine · Gestion', robots: { index: false, follow: false } }

const breadcrumbs = [{ label: 'Prix et or' }, { label: 'Arrondi des prix' }]

type Session = NonNullable<Awaited<ReturnType<typeof ownerSession>>>

/**
 * The store rules' history and the selling currency, through the existing readers (`readPricingReferenceHistory`,
 * `readStoreCurrency`): no new SQL. Null when a read fails, the currency is not one the registry knows, or the history
 * has no single active revision: the page then says so, and shows nothing it could not read.
 */
async function readRounding(session: Session): Promise<RoundingView | null> {
  try {
    const { currency } = await readStoreCurrency(session)
    if (!isRegistryCurrency(currency)) return null
    const history = await readPricingReferenceHistory(session.db, session.user, 'storeRules')
    if (!('storeRules' in history)) return null
    return roundingViewOf(history.storeRules, currency)
  } catch {
    return null
  }
}

// « Arrondi des prix »: owner only, separate from the store settings. The write runs on V3 only; under any other
// authority the rule is read only.
export default async function PriceRoundingPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const view = await readRounding(session)
  if (!view) {
    console.error('Manager price rounding query failed')
    return <ManagerShell section="price-rounding" breadcrumbs={breadcrumbs}>
      <div role="alert"><h1><T>Arrondi des prix indisponible</T></h1><p><T>Impossible de charger la règle d’arrondi. Rien n’a été modifié.</T></p><Link href="/manager/price-rounding"><T>Réessayer</T></Link></div>
    </ManagerShell>
  }
  return <ManagerShell section="price-rounding" listPage breadcrumbs={breadcrumbs}>
    <PriceRounding view={view} writable={databaseAuthority() === 'v3'} />
  </ManagerShell>
}
