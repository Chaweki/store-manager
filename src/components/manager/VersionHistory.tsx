'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Ltr } from './v2/Ltr'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'
import { LocalDateTime } from './LocalDateTime'

type Version = { id: string; timestamp: string; method: string; price: string; currency: string; reference: string; reason: string; status: string }

export function VersionHistory({ productId, productName, expectedLatestId, items, page, totalPages }: { productId: number; productName: string; expectedLatestId?: string; items: Version[]; page: number; totalPages: number }) {
  const ts = useTs()
  const router = useRouter()
  const [selected, setSelected] = useState<Version | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  async function restore() {
    if (!selected || !expectedLatestId || busy) return
    setBusy(true)
    try {
      const response = await fetch(`/manager/api/products/${productId}/restore`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versionId: selected.id, expectedLatestId }) })
      const result = await response.json().catch(() => null) as { error?: unknown; restored?: unknown } | null
      if (!response.ok || result?.restored !== true) {
        setFailed(true)
        setMessage(typeof result?.error === 'string' ? result.error : 'La restauration n’a pas pu être confirmée. Rechargez avant de réessayer.')
      } else {
        setFailed(false)
        setMessage('Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.')
        router.refresh()
      }
    } catch {
      setFailed(true)
      setMessage('Réponse non reçue : la restauration n’est pas confirmée. Rechargez avant de réessayer.')
    } finally { setBusy(false); setSelected(null) }
  }
  return <div className="v2-history">
    <h1><T m={"Historique · {0}"} v0={<Content>{productName}</Content>} /></h1>
    <p><T>Restaurez une version complète en brouillon. La version publiée reste inchangée.</T></p>
    {message && <p role={failed ? 'alert' : 'status'}><T>{message}</T></p>}
    {!items.length ? <p><T>Aucune version disponible.</T></p> : <ul className="v2-history__list">{items.map((item) => <li className="v2-history__item" key={item.id}>
      <div><strong><Ltr><LocalDateTime at={item.timestamp} options={{ dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Paris' }} /></Ltr></strong> · <T>{item.status}</T>
        <p><T>{item.method}</T> · <Ltr>{item.price}</Ltr> · <Ltr>{item.currency}</Ltr></p>
        {item.method === 'Prix personnalisé' && <p><T m={"Référence fixe : {0}{1}"} v0={<Ltr>{item.reference}</Ltr>} v1={item.reason && <> {' '}<T m={"· Motif : {0}"} v0={<Content>{item.reason}</Content>} /></>} /></p>}
      </div>
      <Button onClick={() => { setMessage(''); setSelected(item) }}><T m={"Restaurer {0}"} v0={<span className="v2-sr-only"><T m={"la version {0}"} v0={item.id} /></span>} /></Button>
    </li>)}</ul>}
    <nav aria-label={ts("Pages de l’historique")}>{page > 1 && <Link href={`?page=${page - 1}`}><T>Page précédente</T></Link>}{' '}{page < totalPages && <Link href={`?page=${page + 1}`}><T>Page suivante</T></Link>}</nav>
    <Dialog open={selected !== null} onClose={() => { if (!busy) setSelected(null) }} title="Restaurer cette version en brouillon ?" description={selected ? `La version du ${new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Paris' }).format(new Date(selected.timestamp))} remplacera le brouillon actuel. La vitrine restera inchangée.` : undefined} dismissible={!busy} actions={<><Button onClick={() => setSelected(null)} disabled={busy}><T>Annuler</T></Button><Button variant="primary" loading={busy} onClick={() => void restore()}><T>Restaurer en brouillon</T></Button></>} />
  </div>
}
