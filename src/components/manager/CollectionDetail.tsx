'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, useTransition } from 'react'

import type { CollectionProduct, CollectionSummary } from '@/lib/manager-collections'

import { CollectionFormDialog } from './CollectionFormDialog'
import { deleteBlockedReason, rememberCollectionFlash, sendCollectionRequest, uncertainText, uncertainTitle, useCollectionFlash, useHydrated } from './collection-requests'
import { countJewels, formatPrice } from './product-list-format'
import { Badge } from './v2/Badge'
import { Button } from './v2/Button'
import { Checkbox } from './v2/Choice'
import { Dialog } from './v2/Dialog'
import { Alert, SaveStatus } from './v2/Feedback'
import { SearchField, SelectField } from './v2/Field'
import { Ltr } from './v2/Ltr'
import { ToastRegion, type ToastMessage } from './v2/Toast'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'
import { useManagerLanguage } from './useManagerLanguage'

export type CollectionTarget = { id: number; name: string; published: boolean }

type Props = {
  collection: CollectionSummary
  modified: string | null
  targets: CollectionTarget[]
  allProducts: CollectionProduct[]
  collectionNames: Record<number, string>
}

type Panel = { kind: 'edit' } | { kind: 'add' } | { kind: 'delete' } | { kind: 'move'; product: CollectionProduct }
type Result = { kind: 'refused'; title: string; message: string } | { kind: 'uncertain' }

const movedCount = (body: Record<string, unknown>) => typeof body.moved === 'number'
const deletedId = (body: Record<string, unknown>) => typeof body.id === 'number'
const pendingReason = 'Modifications en attente : publiez-les ou révisez-les avant de déplacer ce bijou.'
const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const movedMessage = (count: number, name: string) => `${count === 1 ? '1 bijou déplacé' : `${count} bijoux déplacés`} vers ${name}.`

function stateBadge(product: CollectionProduct) {
  if (product.state === 'draft') return <Badge tone="draft"><T>Brouillon</T></Badge>
  return <>
    <Badge tone="published"><T>Publié</T></Badge>
    {product.state === 'pending' && <span className="v2-collection-product__pending"><T>Modifications en attente</T></span>}
  </>
}

/** Why this product cannot join this collection, or null. */
function unavailableReason(product: CollectionProduct, target: { published: boolean }): string | null {
  if (product.state === 'pending') return pendingReason
  if (product.state === 'published' && !target.published) return 'Publié : publiez d’abord cette collection pour l’y déplacer.'
  return null
}

// "Ajouter des bijoux": search, multi-select, and what leaves another collection.
// Focus starts on the search, Escape closes it, and focus returns to its button.
function AddProductsSheet({ collection, products, collectionNames, busy, onCancel, onConfirm }: { collection: CollectionSummary; products: CollectionProduct[]; collectionNames: Record<number, string>; busy: boolean; onCancel: () => void; onConfirm: (ids: number[]) => void }) {
  const ts = useTs()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number[]>([])
  const searchRef = useRef<HTMLInputElement>(null)
  const candidates = useMemo(() => {
    const inHere = new Set(collection.products.map((product) => product.id))
    const needle = normalize(query.trim())
    return products.filter((product) => !inHere.has(product.id) && (!needle || normalize(`${product.name} ${product.slug}`).includes(needle)))
  }, [products, collection.products, query])
  const available = candidates.filter((product) => !unavailableReason(product, collection))
  const unavailable = candidates.filter((product) => unavailableReason(product, collection))
  const chosen = products.filter((product) => selected.includes(product.id))
  const currentName = (product: CollectionProduct) => product.collectionId ? collectionNames[product.collectionId] ?? 'Sans collection' : 'Sans collection'
  const sources = [...new Set(chosen.map(currentName))]
  const leaving = chosen.length === 1 ? '1 bijou quittera' : `${chosen.length} bijoux quitteront`
  return <Dialog
    open
    onClose={() => { if (!busy) onCancel() }}
    dismissible={!busy}
    initialFocusRef={searchRef}
    title={`Ajouter à ${collection.nameFr}`}
    className="v2-collection-sheet"
    actions={<>
      <Button disabled={busy} onClick={onCancel}><T>Annuler</T></Button>
      <Button variant="primary" disabled={chosen.length === 0} loading={busy} onClick={() => onConfirm(selected)}>{chosen.length < 2 ? <T m={"Déplacer ce bijou ici"} /> : <T m={"Déplacer {0} bijoux ici"} v0={chosen.length} />}</Button>
    </>}
  >
    <SearchField ref={searchRef} label="Rechercher" placeholder={ts("Rechercher un bijou…")} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
    <p className="v2-sr-only" role="status">{chosen.length === 0 ? <T m={"Aucun bijou choisi"} /> : <T m={"{0} choisi{1}"} v0={<T m={chosen.length < 2 ? '{0} bijou' : '{0} bijoux'} v0={chosen.length} />} v1={chosen.length < 2 ? '' : 's'} />}</p>
    <ul className="v2-collection-sheet__list">
      {available.map((product) => <li key={product.id}>
        <Checkbox
          label={<span className="v2-collection-sheet__item"><span className="v2-collection-sheet__name"><Content>{product.name}</Content></span><span className="v2-collection-sheet__meta"><T m={"Actuellement : {0}"} v0={<Content>{currentName(product)}</Content>} /></span></span>}
          checked={selected.includes(product.id)}
          onChange={(event) => { const { checked } = event.currentTarget; setSelected((current) => checked ? [...current, product.id] : current.filter((id) => id !== product.id)) }}
        />
      </li>)}
      {unavailable.map((product) => <li key={product.id} className="v2-collection-sheet__unavailable">
        <span className="v2-collection-sheet__name"><Content>{product.name}</Content></span>
        <span className="v2-collection-sheet__meta"><T>{unavailableReason(product, collection)}</T></span>
      </li>)}
      {candidates.length === 0 && <li className="v2-collection-sheet__empty">{query ? <T m={"Aucun bijou ne correspond à cette recherche."} /> : <T m={"Tous les bijoux sont déjà dans cette collection."} />}</li>}
    </ul>
    {chosen.length > 0 && <Alert tone="warning" live="off" title={sources.length === 1 ? `${leaving} ${sources[0]}` : `${countJewels(chosen.length)} changeront de collection`}>
      <p>{chosen.length === 1 ? <T m={"{0} changera de collection. Sa publication n’est pas modifiée."} v0={<Content>{chosen[0].name}</Content>} /> : <T m={"{0} changeront de collection. Leur publication n’est pas modifiée."} v0={<Content>{chosen.map((product) => product.name).join(', ')}</Content>} />}</p>
    </Alert>}
  </Dialog>
}

// One collection's page: its products, moving them, and a
// delete that says why it is unavailable. Results state only what the server confirmed.
export function CollectionDetail({ collection, modified, targets, allProducts, collectionNames }: Props) {
  const language = useManagerLanguage()
  const ts = useTs()
  const router = useRouter()
  const ready = useHydrated()
  const [panel, setPanel] = useState<Panel | null>(null)
  const [moveTarget, setMoveTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [refreshing, startRefresh] = useTransition()
  const sending = useRef(false)
  const leftPage = useRef(false)
  const resultRef = useRef<HTMLDivElement>(null)
  const toastCount = useRef(0)
  useCollectionFlash(setToasts)

  useEffect(() => {
    leftPage.current = false
    return () => { leftPage.current = true }
  }, [])

  // After the dialog has returned focus to its trigger, so the result is what the keyboard reaches next.
  useEffect(() => {
    if (result) resultRef.current?.focus()
  }, [result])

  const used = collection.products.length
  // A product's saved versions keep it tied to the collection even after a move.
  const blocked = collection.inUse || used > 0
  const usage = `${countJewels(used)}, dont ${collection.publishedCount} publié${collection.publishedCount < 2 ? '' : 's'}`

  function confirmed(message: string) {
    setPanel(null)
    setResult(null)
    toastCount.current += 1
    setToasts((shown) => [...shown, { id: `done-${toastCount.current}`, tone: 'success', message }])
    startRefresh(() => router.refresh())
  }

  async function send(url: string, method: 'POST' | 'DELETE', payload: unknown, isConfirmed: (body: Record<string, unknown>) => boolean, refusedTitle: string, onConfirmed: (body: Record<string, unknown>) => void) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setResult(null)
    const outcome = await sendCollectionRequest(url, method, payload, isConfirmed)
    if (leftPage.current) return
    sending.current = false
    setBusy(false)
    if (outcome.kind === 'confirmed') { onConfirmed(outcome.body); return }
    setPanel(null)
    setResult(outcome.kind === 'uncertain' ? { kind: 'uncertain' } : { kind: 'refused', title: refusedTitle, message: outcome.message })
  }

  function moveHere(ids: number[]) {
    void send(`/manager/api/collections/${collection.id}/products`, 'POST', { productIds: ids }, movedCount, 'Déplacement impossible', (body) => confirmed(movedMessage(body.moved as number, collection.nameFr)))
  }

  function moveAway(product: CollectionProduct) {
    const target = targets.find((entry) => String(entry.id) === moveTarget)
    if (!target) return
    void send(`/manager/api/collections/${target.id}/products`, 'POST', { productIds: [product.id] }, movedCount, 'Déplacement impossible', (body) => confirmed(movedMessage(body.moved as number, target.name)))
  }

  function remove() {
    void send(`/manager/api/collections/${collection.id}`, 'DELETE', undefined, deletedId, `Suppression impossible pour « ${collection.nameFr} »`, () => {
      rememberCollectionFlash(`Collection « ${collection.nameFr} » supprimée.`)
      router.replace('/manager/collections')
    })
  }

  const moveChoices = panel?.kind === 'move' ? targets.filter((target) => !unavailableReason(panel.product, target)) : []

  return <div className="v2-detail v2-collection">
    <div className="v2-detail__head">
      <div className="v2-detail__titles">
        <p className="v2-detail__pre"><Badge tone={collection.published ? 'published' : 'draft'}>{collection.published ? <T m={"Publié"} /> : <T m={"Brouillon"} />}</Badge></p>
        <h1 className="v2-detail__title"><Content>{collection.nameFr}</Content></h1>
        <p className="v2-detail__meta">{collection.nameAr && <><span lang="ar" dir="rtl"><Content>{collection.nameAr}</Content></span> · </>}<T>{usage}</T></p>
      </div>
      <div className="v2-detail__actions">
        <Button disabled={!ready} onClick={() => setPanel({ kind: 'edit' })}><T>Modifier</T></Button>
        <Button variant="primary" icon="plus" disabled={!ready} loading={refreshing} onClick={() => setPanel({ kind: 'add' })}><T>Ajouter des bijoux</T></Button>
      </div>
      <div ref={resultRef} className="v2-detail__result" tabIndex={-1}>
        {!ready && <SaveStatus state="saving" className="v2-detail__preparing" label="Préparation des actions… Si ce message reste affiché, rechargez la page." />}
        {result?.kind === 'refused' && <Alert tone="danger" title={result.title}><p><T>{result.message}</T></p></Alert>}
        {result?.kind === 'uncertain' && <Alert tone="warning" live="assertive" title={uncertainTitle} actions={<Button onClick={() => window.location.reload()}><T>Recharger la page</T></Button>}><p><T>{uncertainText}</T></p></Alert>}
      </div>
    </div>

    <div className="v2-detail__body">
      <section className="v2-detail__box v2-collection__products">
        <h2 className="v2-detail__box-title"><T>Bijoux de la collection</T></h2>
        <p className="v2-detail__state"><T>Un bijou n’appartient qu’à une collection : le déplacer le retire d’ici.</T></p>
        {used === 0
          ? <p className="v2-collection__empty"><T>Aucun bijou dans cette collection pour l’instant.</T></p>
          : <ul className="v2-collection__list">{collection.products.map((product) => {
            const reasonId = `collection-move-reason-${product.id}`
            const locked = product.state === 'pending'
            return <li key={product.id} className="v2-collection-product">
              {product.mediaId ? <Image unoptimized className="v2-collection-product__thumb" src={`/jewelry-media/${product.mediaId}?preview=1`} alt="" width={48} height={48} /> : <span className="v2-collection-product__thumb" aria-hidden="true" />}
              <span className="v2-collection-product__text">
                <Link className="v2-collection-product__name" href={`/manager/${product.id}`}><Content>{product.name}</Content></Link>
                <span className="v2-collection-product__meta"><T m={"Réf. {0}{1}"} v0={<Ltr>{product.slug}</Ltr>} v1={formatPrice(product.priceMinor, product.currency, language) && <> · <Ltr>{formatPrice(product.priceMinor, product.currency)}</Ltr></>} /></span>
                {locked && <span className="v2-collection-product__meta" id={reasonId}><T>{pendingReason}</T></span>}
              </span>
              <span className="v2-collection-product__state"><T>{stateBadge(product)}</T></span>
              <Button disabled={!ready || locked} aria-describedby={locked ? reasonId : undefined} onClick={() => { setMoveTarget(''); setPanel({ kind: 'move', product }) }}><T>Déplacer…</T></Button>
            </li>
          })}</ul>}
      </section>

      <aside className="v2-detail__side v2-collection__side" aria-label={ts("Informations de la collection")}>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Informations</T></h2>
          <dl className="v2-detail__lines">
            <div className="v2-detail__line"><dt><T>Nom français</T></dt><dd><Content>{collection.nameFr}</Content></dd></div>
            <div className="v2-detail__line"><dt><T>Nom arabe</T></dt><dd lang="ar" dir="rtl">{collection.nameAr ? <Content>{collection.nameAr}</Content> : '—'}</dd></div>
            <div className="v2-detail__line"><dt><T>Identifiant</T></dt><dd><Ltr>{collection.stableId}</Ltr></dd></div>
            <div className="v2-detail__line"><dt><T>Statut</T></dt><dd>{collection.published ? <T m={"Publié"} /> : <T m={"Brouillon"} />}</dd></div>
            <div className="v2-detail__line"><dt><T>Modifiée</T></dt><dd><T>{modified ?? '—'}</T></dd></div>
          </dl>
        </section>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Où elle apparaît</T></h2>
          <p className="v2-detail__state"><T>Filtre de la liste des produits et choix obligatoire avant publication. Publiée, avec au moins un produit publié, elle a sa page dans la vitrine et peut alimenter la page d’accueil.</T></p>
        </section>
        <section className="v2-detail__box">
          <h2 className="v2-detail__box-title"><T>Supprimer</T></h2>
          <Button variant="danger" icon="trash" disabled={!ready || blocked} aria-describedby={blocked ? 'collection-delete-reason' : undefined} onClick={() => setPanel({ kind: 'delete' })}><T>Supprimer la collection</T></Button>
          {blocked && <p className="v2-detail__blocked" id="collection-delete-reason"><T>{deleteBlockedReason(used, collection.historyCount)}</T></p>}
        </section>
      </aside>
    </div>

    <p className="manager-muted manager-notice"><T>Collections et produits fictifs. Noms à relire ; aucune publication externe.</T></p>

    {panel?.kind === 'edit' && <CollectionFormDialog
      collection={{ id: collection.id, nameFr: collection.nameFr, nameAr: collection.nameAr, stableId: collection.stableId, published: collection.published }}
      onClose={() => setPanel(null)}
      onSaved={confirmed}
      onUncertain={() => { setPanel(null); setResult({ kind: 'uncertain' }) }}
    />}
    {panel?.kind === 'add' && <AddProductsSheet collection={collection} products={allProducts} collectionNames={collectionNames} busy={busy} onCancel={() => setPanel(null)} onConfirm={moveHere} />}
    <Dialog
      open={panel?.kind === 'move'}
      role="alertdialog"
      onClose={() => { if (!sending.current) setPanel(null) }}
      dismissible={!busy}
      title={panel?.kind === 'move' ? `Déplacer « ${panel.product.name} » ?` : ''}
      description={`Ce bijou quittera ${collection.nameFr}. Sa publication n’est pas modifiée.`}
      actions={<>
        <Button disabled={busy} onClick={() => setPanel(null)}><T>Annuler</T></Button>
        <Button variant="primary" disabled={!moveTarget} loading={busy} onClick={() => { if (panel?.kind === 'move') moveAway(panel.product) }}><T>Déplacer</T></Button>
      </>}
    >
      {moveChoices.length > 0
        ? <SelectField label="Nouvelle collection" value={moveTarget} onChange={(event) => setMoveTarget(event.currentTarget.value)}>
          <option value=""><T>Choisir une collection</T></option>
          {moveChoices.map((target) => <option key={target.id} value={target.id}>{target.name}{target.published ? '' : <T m={" (brouillon)"} />}</option>)}
        </SelectField>
        : <p className="v2-detail__state"><T>Aucune autre collection ne peut accueillir ce bijou.</T></p>}
    </Dialog>
    <Dialog
      open={panel?.kind === 'delete'}
      role="alertdialog"
      onClose={() => { if (!sending.current) setPanel(null) }}
      dismissible={!busy}
      title={`Supprimer « ${collection.nameFr} » ?`}
      description="Aucun bijou ne l’utilise. La collection et ses deux noms seront supprimés définitivement."
      actions={<>
        <Button disabled={busy} onClick={() => setPanel(null)}><T>Annuler</T></Button>
        <Button variant="danger" loading={busy} onClick={remove}><T>Supprimer</T></Button>
      </>}
    />
    <ToastRegion toasts={toasts} onDismiss={(dismissed) => setToasts((shown) => shown.filter((toast) => toast.id !== dismissed))} />
  </div>
}
