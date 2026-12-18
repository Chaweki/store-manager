'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type SyntheticEvent } from 'react'
import { flushSync } from 'react-dom'

import { isDraftSlug, parseProductDraftInput, parseProductInput } from '@/cms/input'
import type { CurrencyCode } from '@/domain/currency'
import { formatMoney } from '@/domain/money'

import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_DELAY_MS, autosaveDue, resendDue } from './autosave'
import { DraftCreationRecovery } from './DraftCreationRecovery'
import { ProductDetailsStep, type LanguageView } from './ProductDetailsStep'
import { ProductEditorSteps, type StepView } from './ProductEditorSteps'
import { ProductPhotoStep } from './ProductPhotoStep'
import { ProductPriceStep } from './ProductPriceStep'
import { ProductReviewStep, readinessItems } from './ProductReviewStep'
import { productSavedMessage, rememberProductSaved, useProductSavedToast } from './ProductSavedToast'
import { lostResponseMessage, saveFailure, type SaveFailure } from './product-editor-errors'
import { activeMinorOf, countLabel, editorSteps, emptyProductValues, errorsOfStep, fieldLabels, formatPriceInput, hasDraftContent, newDraftSlug, normalizePriceInput, orderedErrorFields, proposeSlug, sceneLabel, stepOfField, validateDraftValues, validateProductValues, type CalculatedPrice, type EditorField, type FieldErrors, type ProductValues } from './product-editor-model'
import { beyondCreation, createThenSave, creationTextRequired, hasCreationText } from './product-editor-create'
import { saveProduct, type SaveOutcome } from './product-editor-save'
import { firstMissingDescription, photoListError, photosPayload, readyPhotos, uploadsPending, type EditorPhoto } from './product-photo-list'
import { creationStorageUnavailable, useDraftCreation } from './useDraftCreation'
import { useDelayedRun, useOnline } from './useAutosave'
import { useProductPhotos, type SavedPhoto } from './useProductPhotos'
import { useUnsavedChangesGuard, type PendingLeave } from './useUnsavedChangesGuard'
import { useManagerLanguage } from './useManagerLanguage'
import type { ManagerLanguage } from './language'
import { Button, buttonClassName } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert, Check, SaveStatus } from './v2/Feedback'
import { ToastRegion, type ToastMessage } from './v2/Toast'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

export type ProductEditorInitial = {
  id: number
  slug: string
  nameFr: string
  nameAr: string
  descriptionFr: string
  descriptionAr: string
  collection: number | null
  scene: number | null
  price: string
  pricingMethod: string
  customPrice: string
  customPriceReason: string
  /** The latest version's activated calculated price and its activation (kept on the version after a switch back). */
  calculatedPriceMinor?: number | null
  calculatedActivation?: number | null
  stableId?: string
  published: boolean
  /** Its published version exists now: such a product must stay complete. */
  live: boolean
  photos: SavedPhoto[]
  /** The latest version when the form opened: a save from an older one is refused. */
  updatedAt?: string
  /** The product's revision when the form opened; every save sends the one it last knew. */
  revision?: string
}

type Option = { id: number; name: string }

/** The owner's save (button), a save by itself (quiet time), or one on a step change or a leave. */
type SaveMode = 'manual' | 'auto' | 'flush'

/** A save as it was sent: an unconfirmed one is resent exactly (D2a), so it can only replay. */
type SentSave = { readonly productId: number; readonly body: FormData; readonly values: ProductValues; readonly photos: string }

const lastStep = editorSteps.length - 1
const headingId = (index: number) => `product-step-${editorSteps[index].key}`
const fieldId = (field: EditorField) => `product-${field}`
const summaryId = 'product-editor-summary'

function valuesOf(initial: ProductEditorInitial | undefined, language: ManagerLanguage): ProductValues {
  if (!initial) return emptyProductValues
  return { slug: initial.slug, nameFr: initial.nameFr, nameAr: initial.nameAr, descriptionFr: initial.descriptionFr, descriptionAr: initial.descriptionAr, collection: String(initial.collection ?? ''), scene: String(initial.scene ?? ''), price: formatPriceInput(initial.price, language), pricingMethod: initial.pricingMethod, customPrice: formatPriceInput(initial.customPrice, language), customPriceReason: initial.customPriceReason }
}

const subscribeToNothing = () => () => undefined
const whenHydrated = () => true
const beforeHydration = () => false

type LeaveState = 'saving' | 'uncertain' | 'unsaved'

function leaveCopy(state: LeaveState | null, leave: PendingLeave | null, editing: boolean) {
  const signOut = leave?.kind === 'sign-out'
  if (state === 'saving') return {
    title: 'Enregistrement en cours',
    description: 'La réponse du serveur est attendue. Cette demande ne peut plus être annulée : le brouillon peut être enregistré même si vous partez, et le résultat ne s’affichera pas ici. Restez pour le voir.',
    action: signOut ? 'Se déconnecter sans attendre' : 'Quitter sans attendre',
  }
  if (state === 'uncertain') return {
    title: 'Enregistrement non confirmé',
    description: 'Ce brouillon a peut-être été enregistré. Si vous partez, vos saisies disparaîtront de ce formulaire : vérifiez ensuite sa dernière version.',
    action: signOut ? 'Se déconnecter' : 'Quitter la page',
  }
  return {
    title: signOut ? 'Se déconnecter sans enregistrer ?' : 'Quitter sans enregistrer ?',
    description: editing ? 'Vos modifications seront perdues. Le bijou garde sa dernière version enregistrée.' : 'Ce nouveau bijou n’a pas été enregistré : votre saisie sera perdue.',
    action: signOut ? 'Se déconnecter sans enregistrer' : 'Quitter sans enregistrer',
  }
}

const sameValues = (a: ProductValues, b: ProductValues) => (Object.keys(a) as (keyof ProductValues)[]).every((key) => a[key] === b[key])

// The four-step product form, for create and edit, on the existing
// routes and rules. A product that is not public may be saved partially,
// and only by this button; a published one stays complete. A save states only
// what the server confirmed. A new product's first save creates it
// (the writer's createDraft, its texts) and then saves the rest of the form to it
// (saveDraft), each under its own grant (product-editor-create.ts). Autosave:
// an existing product saves by itself 1.5 s after the last change and on a step change
// or a leave (autosave.ts); an unconfirmed save is resent exactly; another tab's save
// pauses it (conflict); offline pauses it.
export function ProductEditor({ collections, scenes, initial, currency, nonceRequired = false }: { collections: Option[]; scenes: Option[]; initial?: ProductEditorInitial; currency: CurrencyCode; nonceRequired?: boolean }) {
  const language = useManagerLanguage()
  const ts = useTs()
  const router = useRouter()
  // False in the server's HTML and while React hydrates: every control stays disabled until its handler and state exist.
  const ready = useSyncExternalStore(subscribeToNothing, whenHydrated, beforeHydration)
  const editing = Boolean(initial)
  // A new product created by this form, whose other fields may still be unsaved; or the one a confirmed receipt names.
  const [createdId, setCreatedId] = useState<number | null>(null)
  const creation = useDraftCreation(!initial)
  const productId = initial?.id ?? createdId ?? creation.found?.productId ?? undefined
  // A published product stays complete; anything else may be saved partially, and publishing checks the rest.
  const strict = initial?.live ?? false
  const [values, setValues] = useState(() => valuesOf(initial, language))
  const [baseline, setBaseline] = useState(() => valuesOf(initial, language))
  const album = useProductPhotos(initial?.photos ?? [])
  const [step, setStep] = useState(0)
  const [furthest, setFurthest] = useState(editing ? lastStep : 0)
  const [view, setView] = useState<LanguageView>('both')
  const [slugEdited, setSlugEdited] = useState(editing && !isDraftSlug(initial?.slug ?? ''))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [summary, setSummary] = useState<'step' | 'save' | null>(null)
  const [failure, setFailure] = useState<SaveFailure | null>(null)
  // A save whose result never arrived: it stays stated until a later save is confirmed.
  const [uncertain, setUncertain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [discarded, setDiscarded] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  // The method a click or an arrow key chose while the activated calculated price was selected,
  // waiting for the owner's confirmation; until then the form keeps « Prix calculé », and no save carries the new method.
  const [leavingCalculated, setLeavingCalculated] = useState<'fixed' | 'custom' | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  useProductSavedToast(initial?.id ?? 0, setToasts)
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null)
  const saving = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const draftSlug = useRef<string | null>(null)
  const saveCount = useRef(0)
  const leftPage = useRef(false)
  const lastSavedAt = useRef(initial?.updatedAt)
  // The revision this form last loaded or saved, and the unconfirmed save to resend as it was.
  const revision = useRef(initial?.revision)
  const unconfirmedSave = useRef<SentSave | null>(null)
  const latestPhotos = useRef('')
  const [resends, setResends] = useState(0)
  const [hasUnconfirmed, setHasUnconfirmed] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [restUnsaved, setRestUnsaved] = useState(false)
  const [manualQueued, setManualQueued] = useState(false)
  const online = useOnline()
  // The activated calculated price of the latest version when the form opened; this form never edits it.
  const calculated: CalculatedPrice | null = initial?.calculatedActivation && initial.calculatedPriceMinor ? { amountMinor: initial.calculatedPriceMinor, activationId: initial.calculatedActivation } : null
  // « Prix calculé » is offered while the last SAVED method is calculated. An autosave does not reload the
  // page, so `initial` keeps the method the form opened with: once the draft has saved another method, the form offers
  // it no more, as after a reload and as the leave-calculated-price confirmation says (the server refuses a switch back).
  const calculatedChoice = baseline.pricingMethod === 'calculated' ? calculated : null
  const photos = album.photos
  const attachable = readyPhotos(photos)
  const pendingUploads = uploadsPending(photos)
  const listError = photoListError(photos)

  const dirty = !sameValues(values, baseline) || album.dirty
  const leaveState: LeaveState | null = busy ? 'saving' : uncertain ? 'uncertain' : dirty ? 'unsaved' : null
  const { pending, stay } = useUnsavedChangesGuard(leaveState !== null && !discarded)
  const photoReady = attachable.length > 0
  const liveErrors = validateProductValues(values, { language, photoError: listError ?? (photoReady ? undefined : 'Ajoutez la photo du bijou : elle est requise pour publier.'), photos: attachable })
  const saveErrors = strict ? liveErrors : validateDraftValues(values, { language, photoError: listError, photos: attachable })
  const photosKey = JSON.stringify(photosPayload(photos))
  const unconfirmed = uncertain && hasUnconfirmed
  const autosaveState = {
    ready, productExists: Boolean(productId), dirty, valid: orderedErrorFields(saveErrors).length === 0 && (strict || hasDraftContent(values, photoReady)),
    busy, online, conflict, unconfirmed, uploading: pendingUploads > 0, discarded,
  }
  const resendState = { unconfirmed, attempts: resends, busy, online, conflict, discarded }

  useEffect(() => { latestPhotos.current = photosKey }, [photosKey])

  useEffect(() => {
    if (focusRequest) document.getElementById(focusRequest.id)?.focus()
  }, [focusRequest])

  useEffect(() => {
    leftPage.current = false
    return () => { leftPage.current = true }
  }, [])

  // The owner asked to go while a save ran, and it is now confirmed with nothing newer unsaved.
  useEffect(() => {
    if (!pending || leaveState || discarded) return
    stay()
    if (pending.kind === 'link') router.push(pending.href)
    else pending.run()
  }, [pending, leaveState, discarded, stay, router])

  function change(name: keyof ProductValues, value: string) {
    const next = { ...values, [name]: value }
    const proposed = name === 'nameFr' && !slugEdited
    if (proposed) next.slug = proposeSlug(value)
    if (name === 'slug') setSlugEdited(true)
    setValues(next)
    setFailure((current) => current?.field === name || (proposed && current?.field === 'slug') ? null : current)
    // A field already marked is checked again as it changes, so its message goes as soon as it is right.
    const recheck = strict ? validateProductValues(next, { language, photos: attachable }) : validateDraftValues(next, { language, photos: attachable })
    setErrors((current) => {
      const updated = { ...current }
      for (const field of proposed ? [name, 'slug' as const] : [name]) {
        if (!current[field]) continue
        if (recheck[field]) updated[field] = recheck[field]
        else delete updated[field]
      }
      return updated
    })
  }

  function field(name: keyof ProductValues) {
    return {
      id: fieldId(name),
      name,
      value: values[name],
      error: errors[name],
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const value = event.currentTarget.value
        // Leaving the activated calculated price is saved by autosave and cannot be undone in this
        // form (the server refuses a switch back, product-calculated-fields-refused): it asks first.
        if (name === 'pricingMethod' && calculatedChoice && values.pricingMethod === 'calculated' && (value === 'fixed' || value === 'custom')) {
          setLeavingCalculated(value)
          return
        }
        change(name, value)
      },
    }
  }

  function clearPhotoError() {
    setErrors((current) => {
      const updated = { ...current }
      delete updated.photo
      return updated
    })
    setFailure((current) => current?.field === 'photo' ? null : current)
  }

  function choosePhotos(files: FileList | File[] | null) {
    clearPhotoError()
    void album.choose(files)
  }

  function removePhoto(key: string) {
    clearPhotoError()
    const removal = album.remove(key)
    if (!removal?.undo) return
    const undo = removal.undo
    saveCount.current += 1
    setToasts([{ id: `removed-${saveCount.current}`, tone: 'success', message: removal.photo.attached ? 'Photo retirée du bijou. Le fichier reste conservé en privé.' : 'Photo retirée de la liste.', action: { label: 'Annuler', onClick: undo } }])
  }

  function describePhoto(key: string, language: 'altFr' | 'altAr', value: string) {
    album.describe(key, language, value)
    setFailure((current) => current?.field === language ? null : current)
    setErrors((current) => {
      if (!current[language]) return current
      const updated = { ...current }
      delete updated[language]
      return updated
    })
  }

  function openStep(index: number) {
    setStep(index)
    setFurthest((current) => Math.max(current, index))
  }

  function goToStep(index: number) {
    if (index !== step) flushOnStepChange()
    openStep(index)
    setSummary(null)
    setFailure(null)
    setFocusRequest({ id: headingId(index) })
  }

  function showField(target: EditorField) {
    openStep(stepOfField(target))
    if (target === 'altFr' || target === 'altAr') {
      const photo: EditorPhoto | undefined = firstMissingDescription(photos, target)
      if (photo) album.select(photo.key)
    }
    if (view !== 'both' && ['nameFr', 'descriptionFr', 'nameAr', 'descriptionAr'].includes(target)) setView('both')
    setFocusRequest({ id: fieldId(target) })
  }

  function continueToNext() {
    const stepErrors = Object.fromEntries(errorsOfStep(saveErrors, step).map((name) => [name, saveErrors[name]])) as FieldErrors
    setErrors((current) => {
      const updated = { ...current }
      for (const name of editorSteps[step].fields) delete updated[name]
      return { ...updated, ...stepErrors }
    })
    if (Object.keys(stepErrors).length > 0) {
      setSummary('step')
      setFailure(null)
      setFocusRequest({ id: summaryId })
      return
    }
    goToStep(step + 1)
  }

  // T4: a step change saves now. D1a: a new product is created when the owner leaves Détails with a name or a description.
  function flushOnStepChange() {
    if (productId) { if (autosaveDue(autosaveState)) void save('flush'); return }
    if (step === 1 && hasCreationText(values) && creation.available && !creation.blocked && !busy && online) void save('flush')
  }

  // A save by itself states its failure without moving the owner's focus.
  function noteFailure(found: SaveFailure, mode: SaveMode) {
    if (found.conflict) { setConflict(true); setFailure(null); return }
    if (mode === 'manual') { showFailure(found); return }
    setFailure(found.uncertain ? null : found)
    if (found.uncertain) setUncertain(true)
  }

  function showFailure(found: SaveFailure) {
    setFailure(found.uncertain ? null : found)
    if (found.uncertain) setUncertain(true)
    if (found.field) {
      setErrors((current) => ({ ...current, [found.field as EditorField]: found.message }))
      openStep(stepOfField(found.field))
    }
    setSummary(null)
    setFocusRequest({ id: summaryId })
  }

  async function save(mode: SaveMode = 'manual') {
    const manual = mode === 'manual'
    if (saving.current) { if (manual) setManualQueued(true); return }
    if (conflict && !manual) return
    const incomplete = orderedErrorFields(saveErrors)
    if (incomplete.length > 0) {
      // T4: an invalid field stays unsaved and visible; only the owner's save lists it.
      if (!manual) return
      setErrors(saveErrors)
      setSummary('save')
      setFailure(null)
      openStep(stepOfField(incomplete[0]))
      setFocusRequest({ id: summaryId })
      return
    }
    if (!strict && !hasDraftContent(values, photoReady)) {
      if (!manual) return
      setErrors({})
      showFailure(saveFailure(400, 'Enter at least one detail before saving'))
      return
    }
    if (!productId && !hasCreationText(values)) { if (manual) showFailure({ message: creationTextRequired, field: 'nameFr' }); return }
    if (!productId && !creation.available) { if (manual) showFailure({ message: creationStorageUnavailable }); return }
    if (!productId && creation.blocked) return
    if (!formRef.current) return
    const body = new FormData(formRef.current)
    body.set('price', normalizePriceInput(values.price, language))
    body.set('customPrice', normalizePriceInput(values.customPrice, language))
    body.set('currency', currency)
    // A retry of a pending creation keeps its reference.
    if (!values.slug.trim()) body.set('slug', (!productId && creation.pendingSlug) || (draftSlug.current ??= newDraftSlug()))
    body.delete('language-view')
    body.delete('photo')
    body.delete('altFr')
    body.delete('altAr')
    body.set('photos', photosKey)
    // D2a: one operation id per save, and the revision this form last knew (none just after it created the product).
    body.set('operationId', crypto.randomUUID())
    if (productId && revision.current) body.set('expectedRevision', revision.current)
    // After an unconfirmed save, the version on record may be this form's own.
    if (lastSavedAt.current && !uncertain) body.set('expectedUpdatedAt', lastSavedAt.current)
    // The activation this form showed; the server refuses the save when the latest version names another.
    if (initial) body.set('expectedCalculatedActivation', initial.calculatedActivation ? String(initial.calculatedActivation) : '')
    // The server's own rule is the last word before the request leaves.
    const refused = strict ? parseProductInput(body, currency) : parseProductDraftInput(body, photoReady, currency)
    if (typeof refused === 'string') { if (manual) showFailure(saveFailure(400, refused)); return }

    saving.current = true
    setBusy(true)
    setFailure(null)
    setSummary(null)
    if (!productId) {
      const sequence = await createThenSave(body, beyondCreation(values, attachable.length), {
        create: async (form) => {
          const { result, found } = await creation.create(form)
          if (found) showAddress(found.productId)
          return result
        },
        save: (id, form) => saveProduct(id, form, nonceRequired),
      })
      if (leftPage.current) return
      if (sequence.kind === 'saved' && manual) { finishCreation(sequence.id); return }
      saving.current = false
      setBusy(false)
      if (sequence.kind === 'saved') {
        // D1a: created on leaving Détails; the owner goes on in this form, which now saves to it.
        setCreatedId(sequence.id)
        showAddress(sequence.id)
        confirmSaved({ productId: sequence.id, body, values, photos: photosKey }, { ok: true, id: sequence.id, ...(sequence.updatedAt ? { updatedAt: sequence.updatedAt } : {}), ...(sequence.revision ? { revision: sequence.revision } : {}) }, mode)
      } else if (sequence.kind === 'created') {
        // The draft exists with its texts: every later save of this form goes to it.
        setCreatedId(sequence.id)
        setRestUnsaved(true)
        showAddress(sequence.id)
        noteFailure(sequence.failure, mode)
      }
      return
    }
    await send({ productId, body, values, photos: photosKey }, mode)
  }

  /** Sends one save and states what the server answered. */
  async function send(request: SentSave, mode: SaveMode) {
    const outcome = await saveProduct(request.productId, request.body, nonceRequired)
    // The owner was told the result would not show here, so it must not pull them back either.
    if (leftPage.current) return
    // A new product's form: the owner's save opens its review page.
    if (outcome.ok && !initial && mode === 'manual') { finishCreation(outcome.id); return }
    saving.current = false
    setBusy(false)
    if (!outcome.ok) {
      // D2a: an unconfirmed save is resent as it was; anything else starts again from the form.
      unconfirmedSave.current = outcome.uncertain ? request : null
      setHasUnconfirmed(outcome.uncertain === true)
      noteFailure(outcome, mode)
      return
    }
    confirmSaved(request, outcome, mode)
  }

  /** T5 and D2a: resends the unconfirmed save exactly (same operation id, fields and revision): it can only replay. */
  async function resend() {
    const request = unconfirmedSave.current
    if (!request || saving.current) return
    saving.current = true
    setBusy(true)
    setResends((count) => count + 1)
    await send(request, 'auto')
  }

  function confirmSaved(request: SentSave, outcome: Extract<SaveOutcome, { ok: true }>, mode: SaveMode) {
    unconfirmedSave.current = null
    setHasUnconfirmed(false)
    setResends(0)
    setUncertain(false)
    setFailure(null)
    setRestUnsaved(false)
    setBaseline(request.values)
    // Photos changed while the save ran stay unsaved, for the next one.
    if (latestPhotos.current === request.photos) album.markSaved()
    lastSavedAt.current = outcome.updatedAt ?? lastSavedAt.current
    if (outcome.revision) revision.current = outcome.revision
    setSavedAt(new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date()))
    if (mode !== 'manual') return
    // A new id per save restarts the toast's timer and announces it again.
    saveCount.current += 1
    setToasts([{ id: `saved-${saveCount.current}`, tone: 'success', message: productSavedMessage }])
    router.refresh()
  }

  // D3a: the latest version, as another tab saved it; this form's entries are left behind, as the alert says.
  function reloadLatest() {
    flushSync(() => setDiscarded(true))
    window.location.reload()
  }

  // T4: 1.5 s after the last change. T5 and D2a: an unconfirmed save is resent exactly, a few times.
  useDelayedRun(autosaveDue(autosaveState), `${JSON.stringify(values)}|${photosKey}`, AUTOSAVE_DELAY_MS, () => { void save('auto') })
  useDelayedRun(resendDue(resendState), String(resends), AUTOSAVE_RETRY_DELAY_MS, () => { void resend() })
  // The owner's save asked for while another save ran: it runs once that one ends, on the latest entries.
  useDelayedRun(manualQueued && !busy, 'manual', 0, () => { setManualQueued(false); void save('manual') })
  // D4a: a leave asked for with unsaved changes first tries to save them; the dialog says how it went.
  useDelayedRun(pending !== null && leaveState === 'unsaved' && autosaveDue(autosaveState), 'leave', 0, () => { void save('flush') })

  // Stays busy until the page changes: a second click would save the new product again.
  function finishCreation(id: number) {
    rememberProductSaved(id)
    album.discardHeld()
    setDiscarded(true)
    router.replace(`/manager/${id}`)
  }

  // A reload then opens the product this form now saves to, not an empty new one.
  function showAddress(id: number) {
    window.history.replaceState(null, '', `/manager/${id}/edit`)
  }

  function leave() {
    if (!pending) return
    if (pending.kind === 'sign-out') {
      // Not discarded yet: if the sign-out fails, the entries stay protected.
      stay()
      pending.run()
      return
    }
    leftPage.current = true
    // Synchronously, so the browser's own leave prompt is gone before a full page load starts.
    flushSync(() => setDiscarded(true))
    router.push(pending.href)
  }

  function reset() {
    if (uncertain) {
      // The baseline may be out of date: only the server knows the last saved version.
      flushSync(() => setDiscarded(true))
      window.location.reload()
      return
    }
    setValues(baseline)
    album.resetToSaved()
    setErrors({})
    setSummary(null)
    setFailure(null)
    setConfirmReset(false)
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault()
    if (step < lastStep) continueToNext()
    else void save()
  }

  const stepViews: StepView[] = editorSteps.map(({ key, label }, index) => {
    const shown = errorsOfStep(errors, index).length
    const complete = index < lastStep && errorsOfStep(liveErrors, index).length === 0
    const minor = key === 'price' ? activeMinorOf(values, calculated, language) : null
    const doneMeta = key === 'photo' ? countLabel(attachable.length, 'photo', 'photos') : key === 'details' ? 'FR · AR' : minor !== null ? formatMoney({ amountMinor: minor, currency }, language === 'en' ? 'en' : 'fr') : ''
    const reachable = editing || index <= furthest
    // Whole sentences, one per form, so each has its Arabic.
    if (shown > 0) return { key, label, meta: shown === 1 ? `${shown} champ à corriger` : `${shown} champs à corriger`, state: 'error', reachable }
    if (index === step) return { key, label, meta: 'En cours', state: 'current', reachable }
    if (complete && reachable) return { key, label, meta: doneMeta, state: 'done', reachable }
    return { key, label, meta: 'À faire', state: 'upcoming', reachable }
  })

  const summaryFields = summary === 'step' ? errorsOfStep(errors, step) : orderedErrorFields(errors)
  const fieldCount = countLabel(summaryFields.length, 'champ', 'champs')
  const summaryTitle = failure
    ? 'Enregistrement impossible'
    : summary === 'step'
      ? `${fieldCount} à corriger avant de continuer`
      : strict ? `Brouillon non enregistré : ${fieldCount} à compléter` : `Brouillon non enregistré : ${fieldCount} à corriger`
  const showSummary = Boolean(failure) || (summary !== null && summaryFields.length > 0)
  const leaveDialog = leaveCopy(leaveState, pending, Boolean(productId))
  const linkedFields = failure ? (failure.field ? [failure.field] : []) : summaryFields

  const collectionName = collections.find((item) => String(item.id) === values.collection)?.name
  const sceneKey = scenes.find((item) => String(item.id) === values.scene)?.name
  const sceneName = sceneKey ? sceneLabel(sceneKey) : undefined
  const minor = activeMinorOf(values, calculated, language)
  const primaryPhoto = attachable[0]
  const previewSrc = primaryPhoto ? primaryPhoto.url ?? `/jewelry-media/${primaryPhoto.id}?preview=1&size=thumb` : undefined
  const photoLabel = !primaryPhoto ? '—'
    : attachable.length === 1 ? `${attachable.length} photo · principale : ${primaryPhoto.name}` : `${attachable.length} photos · principale : ${primaryPhoto.name}`
  const stoppedPhoto = photos.filter((photo) => photo.status === 'refused' || photo.status === 'failed').at(-1)
  const nextLabel = step < lastStep ? editorSteps[step + 1].label : ''
  const creationHeld = !productId && creation.blocked

  // autoComplete off: a value the browser restores before hydration would look entered while the state stays empty.
  return <form ref={formRef} id="product-editor-form" className="v2-editor" noValidate autoComplete="off" onSubmit={submit}>
    <fieldset className="v2-editor__fieldset" disabled={!ready}>
    <div className="v2-editor__head">
      <div className="v2-editor__titles">
        <h1 className="v2-editor__title">{initial ? <T m={"Modifier · {0}"} v0={<Content>{initial.nameFr || initial.slug}</Content>} /> : <T m={"Nouveau bijou"} />}</h1>
        {!initial && <p className="v2-editor__subtitle"><T>Brouillon privé · rien n’est visible dans la vitrine avant publication</T></p>}
        <noscript><p className="v2-editor__subtitle"><T>Ce formulaire a besoin de JavaScript : activez-le, puis rechargez la page.</T></p></noscript>
      </div>
      {!ready
        ? <SaveStatus state="saving" className="v2-editor__preparing" label="Préparation du formulaire… Si ce message reste affiché, rechargez la page." />
        : conflict
          ? <SaveStatus state="conflict" label="Modifié ailleurs · enregistrement en pause" live="off" />
        : busy
          ? <SaveStatus state={resends > 0 ? 'retrying' : 'saving'} label={resends > 0 ? 'Nouvel essai d’enregistrement…' : 'Enregistrement…'} />
          : !online && (dirty || unconfirmed)
            ? <SaveStatus state="offline" label="Hors ligne · enregistrement en pause" live="off" />
          : resendDue(resendState)
            ? <SaveStatus state="retrying" label="Nouvel essai dans un instant…" live="off" />
          : pendingUploads > 0
            ? <SaveStatus state="saving" label={`Envoi de ${countLabel(pendingUploads, 'photo', 'photos')}…`} />
          : uncertain
            ? <SaveStatus state="offline" label="Enregistrement non confirmé" live="off" />
            : failure
              ? <SaveStatus state="failed" label="Non enregistré" live="off" />
              : dirty
                ? <SaveStatus state="unsaved" label="Modifications non enregistrées" live="off" />
                : savedAt && <SaveStatus state="saved" label={`Brouillon enregistré · ${savedAt}`} live="off" />}
    </div>

    <ProductEditorSteps steps={stepViews} current={step} onSelect={(index) => { if (index !== step) goToStep(index) }} />

    {!initial && <DraftCreationRecovery pending={Boolean(creation.pending)} pendingSlug={creation.pendingSlug} message={creation.message} found={creation.found} acknowledged={creation.acknowledged} busy={busy || creation.checking} onCheck={() => { void creation.check().then((found) => { if (found) showAddress(found.productId) }) }} onAcknowledge={creation.setAcknowledged} onRelease={creation.release} />}
    {!initial && restUnsaved && <Alert tone="info" live="off" title="Brouillon créé"><T>Ses textes sont enregistrés. Le reste du formulaire (photos, classement et prix) sera enregistré au prochain enregistrement.</T></Alert>}
    {conflict && productId && <Alert tone="warning" title="Ce bijou a été modifié ailleurs" actions={<><Button onClick={reloadLatest}>Recharger la dernière version</Button><a className={buttonClassName('ghost')} href={`/manager/${productId}`} target="_blank" rel="noopener"><T>Ouvrir la dernière version dans un nouvel onglet</T></a></>}><T>Un autre onglet ou une autre fenêtre a enregistré ce bijou après l’ouverture de ce formulaire. L’enregistrement automatique est en pause et vos saisies restent ici. Recharger affiche la dernière version et abandonne les saisies non enregistrées de ce formulaire.</T></Alert>}
    {!online && (dirty || unconfirmed) && <Alert tone="info" live="off" title="Hors ligne"><T>Vos modifications restent dans ce formulaire et seront enregistrées au retour de la connexion. Gardez cet onglet ouvert.</T></Alert>}

    {initial && <Alert tone="info" live="off" title={initial.published ? 'Ce bijou est publié' : 'Modification en brouillon'}>{initial.published ? <T m={"Vos modifications sont enregistrées comme brouillon. La vitrine garde la version publiée jusqu’à ce que vous republiiez."} /> : <T m={"Les modifications sont enregistrées en brouillon. Publiez-les après révision."} />}</Alert>}

    <div className="v2-editor__layout">
      <div className="v2-editor__main">
        <div id={summaryId} className="v2-editor__summary" tabIndex={-1}>
          {showSummary
            ? <Alert tone="danger" title={summaryTitle}>
              {failure ? <p><T>{failure.message}</T></p> : <p><T>Rien n’a été envoyé. Chaque lien place le curseur sur le champ.</T></p>}
              {linkedFields.length > 0 && <ul className="v2-editor__summary-list">
                {linkedFields.map((name) => <li key={name}><a href={`#${fieldId(name)}`} onClick={(event) => { event.preventDefault(); showField(name) }}><T>{fieldLabels[name]}</T></a></li>)}
              </ul>}
            </Alert>
            : uncertain && <Alert tone="warning" live="assertive" title="Enregistrement non confirmé">
              <p><T>{lostResponseMessage}</T></p>
              {/* In a new tab, so the entries stay here while the owner checks. */}
              <ul className="v2-editor__summary-list"><li><a href={productId ? `/manager/${productId}` : '/manager'} target="_blank" rel="noopener">{productId ? <T m={"Ouvrir sa dernière version enregistrée dans un nouvel onglet"} /> : <T m={"Ouvrir la liste des produits dans un nouvel onglet"} />}</a></li></ul>
            </Alert>}
        </div>

        <div className="v2-editor__step-body" hidden={step !== 0}>
          <ProductPhotoStep headingId={headingId(0)} productId={productId ?? null} photos={photos} selected={album.selected} announcement={album.announcement} error={errors.photo ?? stoppedPhoto?.message} errors={errors} onChoose={choosePhotos} onAddExisting={(selected) => { clearPhotoError(); album.addExisting(selected) }} onSelect={album.select} onRetry={(key) => { clearPhotoError(); album.retry(key) }} onRemove={removePhoto} onReplace={(key, file) => { clearPhotoError(); void album.replace(key, file) }} onMove={album.move} onPlace={album.place} onPrimary={album.setPrimary} onDescribe={describePhoto} />
        </div>
        <div className="v2-editor__step-body" hidden={step !== 1}>
          <ProductDetailsStep headingId={headingId(1)} collections={collections} scenes={scenes} stableId={initial?.stableId} view={view} onViewChange={setView} field={field} />
        </div>
        <div className="v2-editor__step-body" hidden={step !== 2}>
          <ProductPriceStep headingId={headingId(2)} field={field} currency={currency} productId={productId ?? null} calculated={calculatedChoice} />
        </div>
        <div className="v2-editor__step-body" hidden={step !== 3}>
          {step === 3 && <ProductReviewStep currency={currency} headingId={headingId(3)} values={values} collectionName={collectionName} sceneName={sceneName} photoLabel={photoLabel} savedId={productId} dirty={dirty} errors={liveErrors} strict={strict} onEdit={goToStep} calculated={calculated} />}
        </div>

        <div className="v2-editor__actions">
          <div className="v2-editor__actions-start">
            {initial
              ? <Button variant="ghost" disabled={!dirty || busy} onClick={() => setConfirmReset(true)}><T>Annuler les modifications</T></Button>
              : <Link className={buttonClassName('ghost')} href="/manager"><T>Annuler</T></Link>}
            {step > 0 && <Button variant="ghost" icon="arrow-left" onClick={() => goToStep(step - 1)}><T m={"Retour · {0}"} v0={editorSteps[step - 1].label} /></Button>}
          </div>
          <div className="v2-editor__actions-end">
            {(step < lastStep || initial) && <Button variant="secondary" loading={busy} disabled={creationHeld} onClick={() => void save()}>{busy ? <T m={"Enregistrement…"} /> : <T m={"Enregistrer le brouillon"} />}</Button>}
            {step < lastStep && <Button variant="primary" type="submit"><T m={"Continuer · {0}"} v0={nextLabel} /></Button>}
            {step === lastStep && !initial && <Button variant="primary" type="submit" loading={busy} disabled={creationHeld}>{busy ? <T m={"Enregistrement…"} /> : <T m={"Enregistrer le brouillon"} />}</Button>}
            {step === lastStep && initial && <Link className={buttonClassName('primary')} href={`/manager/${initial.id}`}><T>Vérifier et publier</T></Link>}
          </div>
        </div>
      </div>

      <aside className="v2-editor__aside" aria-label={ts("Aperçu du bijou")}>
        <p className="v2-editor__aside-label"><T>Aperçu du bijou</T></p>
        <div className="v2-editor__aside-photo">{previewSrc && <Image unoptimized src={previewSrc} alt="" width={300} height={300} loading="lazy" />}</div>
        <p className="v2-editor__aside-name">{values.nameFr ? <bdi lang="fr" dir="ltr">{values.nameFr}</bdi> : <T m={"Nom à saisir"} />}</p>
        {values.nameAr && <p className="v2-editor__aside-name-ar" lang="ar" dir="rtl"><Content>{values.nameAr}</Content></p>}
        <p className="v2-editor__aside-price">{minor === null ? <T m={"Prix à définir"} /> : formatMoney({ amountMinor: minor, currency }, language === 'en' ? 'en' : 'fr')}</p>
        <p className="v2-editor__aside-label"><T>Pour publier</T></p>
        <ul className="v2-editor__checks">
          {readinessItems(liveErrors).map((item) => <Check key={item.label} as="li" state={item.state} label={item.label} meta={item.meta} />)}
        </ul>
        <p className="v2-editor__notice"><T>Produit fictif. Aucun paiement ni commande n’est envoyé.</T></p>
      </aside>
    </div>

    </fieldset>

    <ToastRegion toasts={toasts} onDismiss={() => setToasts([])} />

    <Dialog
      open={pending !== null && leaveState !== null && !discarded}
      role="alertdialog"
      onClose={stay}
      title={leaveDialog.title}
      // The state can change while the dialog is open, when the save's answer arrives.
      description={<span role="status"><T>{leaveDialog.description}</T></span>}
      actions={<>
        <Button onClick={stay}><T>Rester sur la page</T></Button>
        <Button variant="danger" onClick={leave}><T>{leaveDialog.action}</T></Button>
      </>}
    />
    <Dialog
      open={leavingCalculated !== null}
      role="alertdialog"
      onClose={() => setLeavingCalculated(null)}
      title="Quitter le prix calculé activé ?"
      description={calculated ? <T m={"Ce bijou utilise le prix calculé activé ({0}, activation n° {1}). Le brouillon enregistrera aussitôt le nouveau mode, et ce formulaire ne proposera plus « Prix calculé » : pour y revenir, il faudra restaurer une version de l’historique, ou approuver et activer de nouveau un prix calculé. Le prix en vente ne change pas avant « Publier »."} v0={<span dir="ltr">{formatMoney({ amountMinor: calculated.amountMinor, currency }, language)}</span>} v1={calculated.activationId} /> : undefined}
      actions={<>
        <Button onClick={() => setLeavingCalculated(null)}><T>Garder le prix calculé</T></Button>
        <Button variant="danger" onClick={() => {
          const method = leavingCalculated
          setLeavingCalculated(null)
          if (method) change('pricingMethod', method)
        }}>{leavingCalculated === 'custom' ? <T m={"Passer au prix personnalisé"} /> : <T m={"Passer au prix fixe"} />}</Button>
      </>}
    />
    <Dialog
      open={confirmReset}
      role="alertdialog"
      onClose={() => setConfirmReset(false)}
      title="Annuler les modifications ?"
      description={uncertain ? 'Le dernier enregistrement n’a pas été confirmé : le bijou contient peut-être déjà ces modifications. Rechargez la page pour afficher sa dernière version enregistrée.' : 'Vos modifications non enregistrées seront perdues. Le bijou garde sa dernière version enregistrée.'}
      actions={<>
        <Button onClick={() => setConfirmReset(false)}><T>Garder mes modifications</T></Button>
        <Button variant="danger" onClick={reset}>{uncertain ? <T m={"Recharger la page"} /> : <T m={"Annuler les modifications"} />}</Button>
      </>}
    />
  </form>
}
