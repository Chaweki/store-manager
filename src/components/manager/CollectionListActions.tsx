'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'

import { CollectionFormDialog } from './CollectionFormDialog'
import { uncertainText, uncertainTitle, useCollectionFlash, useHydrated } from './collection-requests'
import { Button } from './v2/Button'
import { Alert, SaveStatus } from './v2/Feedback'
import { ToastRegion, type ToastMessage } from './v2/Toast'
import { T } from './i18n/T'

// The list's "Nouvelle collection", its dialog and its results.
export function CollectionListActions() {
  const router = useRouter()
  const ready = useHydrated()
  const [open, setOpen] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [refreshing, startRefresh] = useTransition()
  const toastCount = useRef(0)
  useCollectionFlash(setToasts)

  function saved(message: string) {
    setOpen(false)
    setUncertain(false)
    toastCount.current += 1
    setToasts((shown) => [...shown, { id: `saved-${toastCount.current}`, tone: 'success', message }])
    startRefresh(() => router.refresh())
  }

  return <>
    <Button variant="primary" icon="plus" className="v2-collections__add" disabled={!ready} loading={refreshing} onClick={() => setOpen(true)}><T>Nouvelle collection</T></Button>
    {!ready && <SaveStatus state="saving" className="v2-collections__preparing" label="Préparation des actions… Si ce message reste affiché, rechargez la page." />}
    {uncertain && <div className="v2-collections__result"><Alert tone="warning" live="assertive" title={uncertainTitle} actions={<Button onClick={() => window.location.reload()}><T>Recharger la page</T></Button>}><p><T>{uncertainText}</T></p></Alert></div>}
    {open && <CollectionFormDialog onClose={() => setOpen(false)} onSaved={saved} onUncertain={() => { setOpen(false); setUncertain(true) }} />}
    <ToastRegion toasts={toasts} onDismiss={(dismissed) => setToasts((shown) => shown.filter((toast) => toast.id !== dismissed))} />
  </>
}
