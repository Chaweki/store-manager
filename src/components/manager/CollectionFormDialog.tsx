'use client'

import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react'

import { collectionIdentifierError, collectionNameLimit, collectionNamesError } from '@/cms/collection-input'

import { recognizedCollectionMessages, sendCollectionRequest, type CollectionField } from './collection-requests'
import { proposeSlug } from './product-editor-model'
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert } from './v2/Feedback'
import { ArabicField, TextField } from './v2/Field'
import { T } from './i18n/T'

export type EditableCollection = { id: number; nameFr: string; nameAr: string; stableId: string; published: boolean }
type Errors = Partial<Record<CollectionField, string>>

const fieldIds: Record<CollectionField, string> = { nameFr: 'collection-name-fr', nameAr: 'collection-name-ar', stableId: 'collection-identifier' }
const hasId = (body: Record<string, unknown>) => typeof body.id === 'number'

function localError(serverMessage: string | null, field: CollectionField): Errors {
  if (!serverMessage) return {}
  return { [field]: recognizedCollectionMessages[serverMessage]?.message ?? serverMessage }
}

function validate(nameFr: string, nameAr: string, stableId: string, editing: boolean): Errors {
  const errors: Errors = {}
  if (!nameFr) errors.nameFr = recognizedCollectionMessages['French collection name is required'].message
  if (!nameAr) errors.nameAr = recognizedCollectionMessages['Arabic collection name is required'].message
  const tooLong = collectionNamesError({ nameFr: nameFr || 'x', nameAr: nameAr || 'x' })
  if (tooLong) Object.assign(errors, localError(tooLong, nameFr.length > collectionNameLimit ? 'nameFr' : 'nameAr'))
  if (!editing) Object.assign(errors, localError(collectionIdentifierError(stableId), 'stableId'))
  return errors
}

// "Nouvelle collection", with its validation. The edit
// form is the same dialog, with the identifier locked. It is mounted
// only while open, and only after hydration, so no native submit can happen.
export function CollectionFormDialog({ collection, onClose, onSaved, onUncertain }: { collection?: EditableCollection; onClose: () => void; onSaved: (message: string) => void; onUncertain: () => void }) {
  const editing = Boolean(collection)
  const formId = useId()
  const [nameFr, setNameFr] = useState(collection?.nameFr ?? '')
  const [nameAr, setNameAr] = useState(collection?.nameAr ?? '')
  const [stableId, setStableId] = useState(collection?.stableId ?? '')
  const [identifierEdited, setIdentifierEdited] = useState(editing)
  const [errors, setErrors] = useState<Errors>({})
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [focusField, setFocusField] = useState<{ field: CollectionField } | null>(null)
  const sending = useRef(false)
  const live = collection?.published ?? false
  const dirty = nameFr !== (collection?.nameFr ?? '') || nameAr !== (collection?.nameAr ?? '') || (!editing && stableId !== '')
  useUnsavedChangesGuard(dirty)

  useEffect(() => {
    if (focusField) document.getElementById(fieldIds[focusField.field])?.focus()
  }, [focusField])

  function changeNameFr(value: string) {
    setNameFr(value)
    if (!identifierEdited) setStableId(proposeSlug(value))
    setErrors((current) => ({ ...current, nameFr: undefined, ...(identifierEdited ? {} : { stableId: undefined }) }))
  }

  function close() {
    if (sending.current) return
    if (dirty) setConfirmDiscard(true)
    else onClose()
  }

  async function save(publish: boolean) {
    if (sending.current) return
    const names = { nameFr: nameFr.trim(), nameAr: nameAr.trim() }
    const found = validate(names.nameFr, names.nameAr, stableId, editing)
    const first = (['nameFr', 'nameAr', 'stableId'] as const).find((field) => found[field])
    setErrors(found)
    setRefused(null)
    if (first) { setFocusField({ field: first }); return }
    sending.current = true
    setBusy(true)
    const outcome = collection
      ? await sendCollectionRequest(`/manager/api/collections/${collection.id}`, 'PUT', { ...names, publish }, hasId)
      : await sendCollectionRequest('/manager/api/collections', 'POST', { ...names, stableId, publish }, hasId)
    sending.current = false
    setBusy(false)
    if (outcome.kind === 'uncertain') { onUncertain(); return }
    if (outcome.kind === 'refused') {
      if (outcome.field) { setErrors({ [outcome.field]: outcome.message }); setFocusField({ field: outcome.field }) }
      else setRefused(outcome.message)
      return
    }
    const name = names.nameFr
    onSaved(collection ? (publish && !live ? `Collection « ${name} » publiée.` : `Collection « ${name} » enregistrée.`) : publish ? `Collection « ${name} » créée et publiée.` : `Collection « ${name} » créée en brouillon.`)
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault()
    void save(false)
  }

  return <>
    <Dialog
      open
      onClose={close}
      dismissible={!busy}
      title={collection ? `Modifier « ${collection.nameFr} »` : 'Nouvelle collection'}
      className="v2-collection-form"
      actions={<>
        <Button disabled={busy} onClick={close}><T>Annuler</T></Button>
        {live
          ? <Button variant="primary" type="submit" form={formId} loading={busy}><T>Enregistrer</T></Button>
          : <>
            <Button type="submit" form={formId} loading={busy}><T>Enregistrer en brouillon</T></Button>
            <Button variant="primary" loading={busy} onClick={() => void save(true)}>{editing ? <T m={"Enregistrer et publier"} /> : <T m={"Créer et publier"} />}</Button>
          </>}
      </>}
    >
      {refused && <Alert tone="danger" title="Enregistrement impossible"><p><T>{refused}</T></p></Alert>}
      <form id={formId} className="v2-collection-form__fields" noValidate autoComplete="off" onSubmit={submit}>
        <TextField id={fieldIds.nameFr} label="Nom" language="fr" counter maxLength={collectionNameLimit} value={nameFr} error={errors.nameFr} help="Affiché dans les filtres et le formulaire des bijoux." onChange={(event) => changeNameFr(event.currentTarget.value)} />
        <ArabicField id={fieldIds.nameAr} label="Nom" counter maxLength={collectionNameLimit} value={nameAr} error={errors.nameAr} help="Requis : les deux langues sont publiées ensemble." onChange={(event) => { setNameAr(event.currentTarget.value); setErrors((current) => ({ ...current, nameAr: undefined })) }} />
        <TextField ltr id={fieldIds.stableId} label="Identifiant" maxLength={collectionNameLimit} value={stableId} error={errors.stableId} disabled={editing} help={editing ? 'Définitif : il ne change pas après la création.' : 'Proposé depuis le nom français ; unique et définitif après création.'} onChange={(event) => { setStableId(event.currentTarget.value); setIdentifierEdited(true); setErrors((current) => ({ ...current, stableId: undefined })) }} />
      </form>
      {!live && <p className="v2-collection-form__note"><T>Seules les collections publiées sont proposées dans le formulaire des bijoux. Une collection en brouillon reste privée.</T></p>}
    </Dialog>
    <Dialog
      open={confirmDiscard}
      role="alertdialog"
      onClose={() => setConfirmDiscard(false)}
      title="Abandonner cette saisie ?"
      description="Ce que vous avez saisi n’a pas été enregistré et sera perdu."
      actions={<>
        <Button onClick={() => setConfirmDiscard(false)}><T>Continuer la saisie</T></Button>
        <Button variant="danger" onClick={onClose}><T>Abandonner</T></Button>
      </>}
    />
  </>
}
