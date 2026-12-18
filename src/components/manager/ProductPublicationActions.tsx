'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react'

import { useProductSavedToast } from './ProductSavedToast'
import { rememberCollectionFlash } from './collection-requests'
import { deleteDescription, hideDescription, hidePendingNote, publicationCopy, publishDescription, publishReminders, requestDraftDelete, requestPublication, type PublicationAction, type PublicationOutcome } from './product-publication'
import { Button, buttonClassName } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert, SaveStatus } from './v2/Feedback'
import { Icon } from './v2/Icon'
import { ToastRegion, type ToastMessage } from './v2/Toast'
import { T } from './i18n/T'

const subscribeToNothing = () => () => undefined
const whenHydrated = () => true
const beforeHydration = () => false

type Props = {
  id: number
  title: string
  /** Visitors can read this product, so it can be hidden. */
  live: boolean
  /** A version is waiting to be published: a draft, or a published product's pending changes. */
  publishable: boolean
  /** Why publishing is unavailable, as the id of the sentence that says so. */
  blockedBy?: string
  /** A draft that was never published may be deleted. */
  deletable: boolean
  /** `priceChange`: the price change this publication makes with a calculated price, or null. */
  summary: { sceneName: string; collectionName: string; priceLabel: string; priceChange?: string | null }
}

type Result = { action: PublicationAction | 'delete'; outcome: Exclude<PublicationOutcome, { kind: 'confirmed' }> }

// The page's actions, the publication and hide confirmations, and their
// results. It calls the existing publish route and states only what the server confirmed.
export function ProductPublicationActions({ id, title, live, publishable, blockedBy, deletable, summary }: Props) {
  const router = useRouter()
  // False in the server's HTML and while React hydrates: the button is unavailable until its handler exists.
  const ready = useSyncExternalStore(subscribeToNothing, whenHydrated, beforeHydration)
  const [asked, setAsked] = useState<PublicationAction | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [refreshing, startRefresh] = useTransition()
  const sending = useRef(false)
  const leftPage = useRef(false)
  const resultRef = useRef<HTMLDivElement>(null)
  const mainActionRef = useRef<HTMLButtonElement>(null)
  const refocusAfterHide = useRef(false)
  const toastCount = useRef(0)
  useProductSavedToast(id, setToasts)

  useEffect(() => {
    leftPage.current = false
    return () => { leftPage.current = true }
  }, [])

  // After the dialog has returned focus to its trigger, so the result is what the keyboard reaches next.
  useEffect(() => {
    if (result) resultRef.current?.focus()
  }, [result])

  // One button stays in place through publishing and hiding, so it keeps the keyboard's focus. A pending
  // product has a second one, "Masquer", which leaves once it is used: focus moves to what remains.
  const mainAction: PublicationAction = publishable ? 'publish' : 'hide'
  const pending = live && publishable
  const copy = publicationCopy[asked ?? mainAction]

  useEffect(() => {
    if (pending || !refocusAfterHide.current) return
    refocusAfterHide.current = false
    if (mainActionRef.current?.disabled) resultRef.current?.focus()
    else mainActionRef.current?.focus()
  }, [pending])

  async function confirm() {
    if (sending.current || !asked) return
    sending.current = true
    setBusy(true)
    setResult(null)
    const current = asked
    const outcome = current === 'delete' ? await requestDraftDelete(id) : await requestPublication(id, current)
    if (leftPage.current) return
    if (current === 'delete' && outcome.kind === 'confirmed') {
      // Stays busy until the page changes: the product no longer exists.
      rememberCollectionFlash(publicationCopy.delete.confirmed)
      router.replace('/manager')
      return
    }
    sending.current = false
    setBusy(false)
    setAsked(null)
    if (outcome.kind !== 'confirmed') { setResult({ action: current, outcome }); return }
    refocusAfterHide.current = current === 'hide' && pending
    toastCount.current += 1
    setToasts((shown) => [...shown, { id: `publication-${toastCount.current}`, tone: 'success', message: publicationCopy[current].confirmed }])
    startRefresh(() => router.refresh())
  }

  function cancel() {
    if (!sending.current) setAsked(null)
  }

  return <>
    <div className="v2-detail__actions">
      {/* The private preview needs a complete product; it would answer 404 before that. */}
      {!blockedBy && <a className={buttonClassName('secondary')} href={`/fr/preview/${id}`}><T>Aperçu privé FR</T></a>}
      {!blockedBy && <a className={buttonClassName('secondary')} href={`/ar/preview/${id}`}><T>Aperçu privé AR</T></a>}
      <Button ref={mainActionRef} variant={publishable ? 'primary' : 'secondary'} disabled={!ready || (publishable && Boolean(blockedBy))} loading={refreshing} aria-describedby={publishable ? blockedBy : undefined} onClick={() => setAsked(mainAction)}><T>{publicationCopy[mainAction].trigger}</T></Button>
      {pending && <Button variant="secondary" disabled={!ready} loading={refreshing} onClick={() => setAsked('hide')}><T>{publicationCopy.hide.trigger}</T></Button>}
      <Link className={buttonClassName(publishable ? 'secondary' : 'primary')} href={`/manager/${id}/edit`}><T>Modifier</T></Link>
      {deletable && <Button variant="ghost" icon="trash" disabled={!ready} onClick={() => setAsked('delete')}><T>{publicationCopy.delete.trigger}</T></Button>}
    </div>

    <div ref={resultRef} className="v2-detail__result" tabIndex={-1}>
      {!ready && <SaveStatus state="saving" className="v2-detail__preparing" label="Préparation des actions… Si ce message reste affiché, rechargez la page." />}
      {result?.outcome.kind === 'refused' && <Alert tone="danger" title={publicationCopy[result.action].refused} actions={result.outcome.editable ? <Link className={buttonClassName('secondary')} href={`/manager/${id}/edit`}><T>Modifier ce bijou</T></Link> : undefined}>
        <p><T>{result.outcome.message}</T></p>
      </Alert>}
      {result?.outcome.kind === 'uncertain' && <Alert tone="warning" live="assertive" title={publicationCopy[result.action].uncertain} actions={<Button onClick={() => window.location.reload()}><T>Recharger la page</T></Button>}>
        <p><T>{publicationCopy[result.action].uncertainText}</T></p>
      </Alert>}
    </div>

    <ToastRegion toasts={toasts} onDismiss={(dismissed) => setToasts((shown) => shown.filter((toast) => toast.id !== dismissed))} />

    <Dialog
      open={asked !== null}
      role="alertdialog"
      onClose={cancel}
      dismissible={!busy}
      title={copy.title(title)}
      description={asked === 'delete' ? deleteDescription : asked === 'hide' ? (pending ? `${hideDescription} ${hidePendingNote}` : hideDescription) : publishDescription(summary)}
      actions={<>
        <Button disabled={busy} onClick={cancel}><T>Annuler</T></Button>
        <Button variant={asked === 'publish' ? 'primary' : 'danger'} loading={busy} onClick={() => void confirm()}><T>{copy.action}</T></Button>
      </>}
    >
      {asked === 'publish' && <>
        {summary.priceChange && <p className="v2-detail__dialog-note" data-testid="publish-price-change"><T m={"{0}. La publication vérifie de nouveau l’approbation du prix calculé ; si elle ne vaut plus, rien n’est publié."} v0={<strong><T>{summary.priceChange}</T></strong>} /></p>}
        <ul className="v2-detail__reminders">
          {publishReminders.map((reminder) => <li key={reminder}><Icon name="check-circle" size={16} /><span><T>{reminder}</T></span></li>)}
        </ul>
        <p className="v2-detail__dialog-note"><T>Produit fictif · aperçu privé sans modification de la vitrine avant publication.</T></p>
      </>}
    </Dialog>
  </>
}
