'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'

import type { PublicationStatus } from '@/cms/product-readiness'

import { announceProductListToast } from './ProductListFlash'
import { hideDescription, hidePendingNote, publicationCopy, requestPublication, type PublicationOutcome } from './product-publication'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert } from './v2/Feedback'
import { Menu, type MenuItem } from './v2/Menu'
import { T } from './i18n/T'

const incompleteHint = 'À compléter'

// A row's menu ("Menu d’une ligne"): the links that exist, "Masquer" for a product visitors can read, and
// "Supprimer" visible but unavailable. The private preview needs a complete product.
function rowMenuItems(id: number, status: PublicationStatus, onHide: () => void): MenuItem[] {
  const previewBlocked = status.missing > 0
  const live = status.kind === 'published' || status.kind === 'published-pending'
  return [
    { id: 'view', label: 'Voir la fiche', icon: 'eye', href: `/manager/${id}` },
    { id: 'edit', label: 'Modifier', icon: 'pencil-simple', href: `/manager/${id}/edit` },
    { id: 'preview-fr', label: 'Aperçu privé FR', icon: 'arrow-square-out', href: `/fr/preview/${id}`, disabled: previewBlocked, hint: previewBlocked ? incompleteHint : undefined },
    { id: 'preview-ar', label: 'Aperçu privé AR', icon: 'arrow-square-out', href: `/ar/preview/${id}`, disabled: previewBlocked, hint: previewBlocked ? incompleteHint : undefined },
    ...(live ? [{ id: 'hide', label: 'Masquer (repasser en brouillon)', icon: 'eye-slash', onSelect: onHide, separatorBefore: true } satisfies MenuItem] : []),
    { id: 'delete', label: 'Supprimer', icon: 'trash', hint: 'À venir', disabled: true, tone: 'danger', separatorBefore: !live },
  ]
}

type Failure = Exclude<PublicationOutcome, { kind: 'confirmed' }>

/** The row's menu and its hide confirmation. It calls the existing publish route and states only what the server confirmed. */
export function ProductRowMenu({ id, name, status }: { id: number; name: string; status: PublicationStatus }) {
  const router = useRouter()
  const [asked, setAsked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [, startRefresh] = useTransition()
  const sending = useRef(false)
  const failureRef = useRef<HTMLDivElement>(null)
  const copy = publicationCopy.hide

  // The dialog stays open on a failure: the row has no room for the message, and focus stays in the dialog.
  useEffect(() => {
    if (failure) failureRef.current?.focus()
  }, [failure])

  async function confirm() {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    const outcome = await requestPublication(id, 'hide')
    sending.current = false
    setBusy(false)
    if (outcome.kind !== 'confirmed') { setFailure(outcome); return }
    setAsked(false)
    announceProductListToast(copy.confirmed)
    startRefresh(() => router.refresh())
  }

  function close() {
    if (sending.current) return
    setAsked(false)
    setFailure(null)
  }

  return <>
    <Menu label={`Actions pour ${name}`} items={rowMenuItems(id, status, () => setAsked(true))} />
    <Dialog
      open={asked}
      role="alertdialog"
      onClose={close}
      dismissible={!busy}
      title={copy.title(name)}
      description={<><T>{hideDescription}</T>{status.kind === 'published-pending' && <> <T>{hidePendingNote}</T></>}</>}
      actions={<>
        <Button disabled={busy} onClick={close}>{failure ? <T m={"Fermer"} /> : <T m={"Annuler"} />}</Button>
        {failure?.kind === 'uncertain'
          ? <Button variant="primary" onClick={() => window.location.reload()}><T>Recharger la page</T></Button>
          : <Button variant="danger" loading={busy} onClick={() => void confirm()}><T>{copy.action}</T></Button>}
      </>}
    >
      {failure && <div ref={failureRef} tabIndex={-1} className="v2-list__hide-result">
        {failure.kind === 'refused'
          ? <Alert tone="danger" title={copy.refused}><p><T>{failure.message}</T></p></Alert>
          : <Alert tone="warning" live="assertive" title={copy.uncertain}><p><T>{copy.uncertainText}</T></p></Alert>}
      </div>}
    </Dialog>
  </>
}
