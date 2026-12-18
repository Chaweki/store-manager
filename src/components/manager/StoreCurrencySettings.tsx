'use client'

import { useState } from 'react'
import type { CurrencyCode } from '@/domain/currency'
import { formatMoney } from '@/domain/money'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { SelectField } from './v2/Field'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

const names: Record<CurrencyCode, string> = { EUR: 'Euro', USD: 'Dollar américain', AED: 'Dirham des Émirats arabes unis', DZD: 'Dinar algérien' }

export function StoreCurrencySettings({ initial, locked }: { initial: CurrencyCode; locked: boolean }) {
  const ts = useTs()
  const [current, setCurrent] = useState(initial)
  const [choice, setChoice] = useState(initial)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function save() {
    setBusy(true); setMessage('')
    try {
      const response = await fetch('/manager/api/store-currency', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currency: choice }) })
      const body: unknown = await response.json()
      if (response.ok && body && typeof body === 'object' && 'currency' in body && body.currency === choice) {
        setCurrent(choice); setMessage('Devise enregistrée.'); setConfirm(false)
      } else if (response.status === 409) {
        setMessage('Changement refusé : des prix ou leurs versions conservées existent. Aucun prix n’a été converti.')
        setConfirm(false)
      } else { setMessage('Changement non confirmé. Rechargez la page avant de réessayer.'); setConfirm(false) }
    } catch { setMessage('Changement non confirmé. Rechargez la page avant de réessayer.'); setConfirm(false) }
    finally { setBusy(false) }
  }
  return <div className="v2-currency">
    <header><h1><T>Devise de la boutique</T></h1><p><T>Une seule devise pour toute la boutique. Les prix ne sont jamais convertis automatiquement.</T></p></header>
    <div className="v2-currency__layout">
      <section className="v2-panel v2-currency__main" aria-labelledby="currency-current">
        <h2 id="currency-current"><T>Devise actuelle</T></h2>
        <p><T m={"{0} · 2 décimales"} v0={<strong><T>{current}</T> · <T>{names[current]}</T></strong>} /></p>
        <SelectField label="Choisir une devise" id="store-currency" value={choice} onChange={(event) => setChoice(event.target.value as CurrencyCode)} disabled={busy || locked}>
          {(Object.keys(names) as CurrencyCode[]).map((code) => <option key={code} value={code}>{code} · {ts(names[code])}</option>)}
        </SelectField>
        <Button variant="primary" disabled={busy || locked || choice === current} onClick={() => setConfirm(true)}><T>Modifier la devise…</T></Button>
        <p>{locked ? <T m={"Changement bloqué : un produit ou une version conservée possède un prix."} /> : <T m={"Le changement est bloqué si un produit ou une version conservée possède un prix."} />}</p>
        <p role="status" aria-live="polite"><T>{message}</T></p>
      </section>
      <aside className="v2-currency__aside">
        <section className="v2-panel"><h2><T>Règles</T></h2><ul><li><T>Une devise par boutique.</T></li><li><T>Chaque prix garde sa devise de saisie.</T></li><li><T>Aucune conversion automatique.</T></li></ul></section>
        <section className="v2-panel"><h2><T>Aperçu d’affichage</T></h2><p><T m={"Exemple fictif en français : {0}"} v0={formatMoney({ amountMinor: 290000, currency: current }, 'fr')} /></p><p><T m={"Exemple fictif en arabe : {0}"} v0={<span lang="ar" dir="rtl"><T>{formatMoney({ amountMinor: 290000, currency: current }, 'ar')}</T></span>} /></p></section>
      </aside>
    </div>
    <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Passer de ${current} à ${choice} ?`} description="Aucun prix ne sera converti. Le changement est refusé si des prix ou leurs versions conservées existent." actions={<><Button onClick={() => setConfirm(false)} disabled={busy}><T>Annuler</T></Button><Button variant="primary" loading={busy} onClick={save}><T>Confirmer</T></Button></>} />
  </div>
}
