import { redirect } from 'next/navigation'
import { readStoreCurrency, readStoreCurrencyLocked } from '@/cms/native-reads'
import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { StoreCurrencySettings } from '@/components/manager/StoreCurrencySettings'
import { isCurrencyCode } from '@/domain/currency'

export const dynamic = 'force-dynamic'
export default async function CurrencyPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  // Native reads: the store currency (src/cms/native-reads.ts) and the lock snapshot too, the same statement on the
  // same pool without Payload's drizzle handle; the database guard stays authoritative on change.
  const setting = await readStoreCurrency(session)
  if (!isCurrencyCode(setting.currency)) throw new Error('Store currency is unavailable')
  const locked = await readStoreCurrencyLocked(session)
  return <ManagerShell section="currency" breadcrumbs={[{ label: 'Prix et or' }, { label: 'Prix', href: '/manager/pricing' }, { label: 'Devise de la boutique' }]}><StoreCurrencySettings initial={setting.currency} locked={locked} /></ManagerShell>
}
