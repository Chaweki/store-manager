'use client'

import Image from 'next/image'
import { useRef, useState, type DragEvent } from 'react'

import { fieldLimits } from './product-editor-model'
import { PhotoPicker } from './PhotoPicker'
import { photoAccept, photoConstraints } from './product-photo'
import { descriptionStatus, maxEditorPhotos, placesLeft, type EditorPhoto } from './product-photo-list'
import { Button } from './v2/Button'
import { Alert } from './v2/Feedback'
import { ArabicField, TextField } from './v2/Field'
import { Icon } from './v2/Icon'
import { classNames } from './v2/class-names'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

type Props = {
  headingId: string
  productId: number | null
  photos: EditorPhoto[]
  selected: string | null
  announcement: string
  error?: string
  errors: { altFr?: string; altAr?: string }
  onChoose: (files: FileList | File[] | null) => void
  onAddExisting: (photos: { id: number; filename: string }[]) => void
  onSelect: (key: string) => void
  onRetry: (key: string) => void
  onRemove: (key: string) => void
  onReplace: (key: string, file: File) => void
  onMove: (key: string, delta: number) => void
  onPlace: (key: string, targetKey: string) => void
  onPrimary: (key: string) => void
  onDescribe: (key: string, language: 'altFr' | 'altAr', value: string) => void
}

const previewOf = (photo: EditorPhoto) => photo.url ?? (photo.id ? `/jewelry-media/${photo.id}?preview=1&size=thumb` : undefined)

function PhotoCard({ photo, position, selected, dragging, onSelect, onRetry, onRemove, onDragStart, onDrop }: {
  photo: EditorPhoto
  position: number
  selected: boolean
  dragging: boolean
  onSelect: () => void
  onRetry: () => void
  onRemove: () => void
  onDragStart: () => void
  onDrop: () => void
}) {
  const ts = useTs()
  const preview = previewOf(photo)
  const ready = photo.status === 'ready'
  const stopped = photo.status === 'failed' || photo.status === 'refused'
  const description = descriptionStatus(photo)
  const frame = <>
    {preview && photo.status !== 'refused' && <Image unoptimized src={preview} alt="" width={176} height={176} loading="lazy" draggable={false} />}
    {photo.status === 'checking' && <Icon name="circle-notch" size={24} className="v2-spin" />}
    {stopped && <span className="v2-photo__refused-icon"><Icon name="warning-circle" size={24} /></span>}
    {ready && position === 0 && <span className="v2-photo__primary"><T>Principale</T></span>}
    {photo.status === 'uploading' && <span className="v2-photo-card__progress">{photo.progress === undefined ? <T m={"En attente"} /> : <T m={"Envoi · {0} %"} v0={photo.progress} />}</span>}
    {photo.status === 'verifying' && <span className="v2-photo-card__progress"><T>Vérification…</T></span>}
  </>
  return <li
    className={classNames('v2-photo-card', selected && 'v2-photo-card--selected', stopped && 'v2-photo-card--refused', dragging && 'v2-photo-card--dragging')}
    draggable={ready}
    onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; onDragStart() }}
    onDragOver={(event) => { if (ready) event.preventDefault() }}
    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onDrop() }}
  >
    {ready
      ? <button type="button" className="v2-photo-card__frame" aria-pressed={selected} aria-label={ts(position === 0 ? 'Photo {0} : {1}, principale. {2}. Afficher ses options' : 'Photo {0} : {1}. {2}. Afficher ses options', [String(position + 1), photo.name, ts(description.label)])} onClick={onSelect}><T>{frame}</T></button>
      : <div className="v2-photo-card__frame"><T>{frame}</T></div>}
    <p className="v2-photo__name"><Content>{photo.name}</Content></p>
    {ready && <p className={classNames('v2-photo__state', !description.complete && 'v2-photo__state--warning')}><T>{description.label}</T></p>}
    {photo.status === 'uploading' && photo.progress !== undefined && <span className="v2-sr-only" role="progressbar" aria-label={ts('Envoi de {0}', [photo.name])} aria-valuenow={photo.progress} aria-valuemin={0} aria-valuemax={100} />}
    {stopped && <p className="v2-photo__state v2-photo__state--error"><T>{photo.message}</T></p>}
    {photo.status === 'failed' && photo.file && <Button variant="ghost" icon="arrows-clockwise" onClick={onRetry}><T>Réessayer</T></Button>}
    {!ready && <Button variant="ghost" icon="x" aria-label={ts('Retirer {0}', [photo.name])} onClick={onRemove}><T>Retirer</T></Button>}
  </li>
}

// The photo step and its upload states. The first photo is the primary; a drag has
// buttons as its keyboard and touch equivalent. The camera button is left out.
export function ProductPhotoStep({ headingId, productId, photos, selected, announcement, error, errors, onChoose, onAddExisting, onSelect, onRetry, onRemove, onReplace, onMove, onPlace, onPrimary, onDescribe }: Props) {
  const ts = useTs()
  const inputRef = useRef<HTMLInputElement>(null)
  const replaceRef = useRef<HTMLInputElement>(null)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [draggedKey, setDraggedKey] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const left = placesLeft(photos)
  const position = photos.findIndex((photo) => photo.key === selected)
  const current = position >= 0 && photos[position].status === 'ready' ? photos[position] : null

  function onDropFiles(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDraggingFiles(false)
    if (event.dataTransfer.files.length > 0) onChoose(event.dataTransfer.files)
  }

  function removeWithFocus(key: string) {
    onRemove(key)
    // The element it was on is gone: focus stays in the step.
    window.setTimeout(() => (document.querySelector<HTMLElement>('.v2-photo-card__frame[aria-pressed="true"]') ?? inputRef.current)?.focus(), 0)
  }

  return <section className="v2-panel v2-editor__panel">
    <div className="v2-editor__panel-head">
      <h2 id={headingId} tabIndex={-1} className="v2-editor__heading"><T>Photos du bijou</T></h2>
      <p><T>La première photo est la photo principale : elle apparaît dans la liste et dans la vitrine. Glissez une photo, ou utilisez ses boutons, pour changer l’ordre.</T></p>
    </div>

    <div className={classNames('v2-upload', draggingFiles && 'v2-upload--dragging', error && 'v2-upload--invalid')} onDragOver={(event) => { if (!draggedKey) { event.preventDefault(); setDraggingFiles(true) } }} onDragLeave={() => setDraggingFiles(false)} onDrop={onDropFiles}>
      <span className="v2-upload__tile"><Icon name="image-square" size={22} /></span>
      <p className="v2-upload__title"><T>Déposez les photos du bijou ici</T></p>
      <label className={classNames('v2-button v2-button--secondary v2-upload__choose')}>
        <input
          ref={inputRef}
          id="product-photo"
          className="v2-upload__input"
          type="file"
          name="photo"
          accept={photoAccept}
          multiple
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'product-photo-constraints product-photo-error' : 'product-photo-constraints'}
          // Cleared at once: the list keeps the files, and choosing the same one again must still fire.
          onChange={(event) => { onChoose(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '' }}
        />
        <span><T>Choisir des fichiers</T></span>
      </label>
      <p className="v2-upload__constraints" id="product-photo-constraints"><T m={"{0} · {1} photos au plus{2}"} v0={<T>{photoConstraints}</T>} v1={maxEditorPhotos} v2={left < maxEditorPhotos ? ` · encore ${left}` : ''} /></p>
      <Button variant="secondary" disabled={left === 0} onClick={() => setPickerOpen(true)}><T>Choisir dans la photothèque</T></Button>
    </div>

    {pickerOpen && <PhotoPicker productId={productId} selectedIds={photos.flatMap((photo) => photo.id ? [photo.id] : [])} capacity={left} onClose={() => setPickerOpen(false)} onAdd={onAddExisting} />}

    {error && <p className="v2-photo__state v2-photo__state--error" id="product-photo-error"><Icon name="warning-circle" size={14} /><T>{error}</T></p>}
    <p className="v2-sr-only" role="status"><T>{announcement}</T></p>

    {photos.length > 0 && <ul className="v2-photos" aria-label={ts("Photos du bijou, dans l’ordre")} onDragEnd={() => setDraggedKey(null)}>
      {photos.map((photo, index) => <PhotoCard
        key={photo.key}
        photo={photo}
        position={index}
        selected={photo.key === selected}
        dragging={photo.key === draggedKey}
        onSelect={() => onSelect(photo.key)}
        onRetry={() => onRetry(photo.key)}
        onRemove={() => removeWithFocus(photo.key)}
        onDragStart={() => setDraggedKey(photo.key)}
        onDrop={() => { if (draggedKey) onPlace(draggedKey, photo.key); setDraggedKey(null) }}
      />)}
    </ul>}

    {current && <div className="v2-photo-detail">
      <div className="v2-photo-detail__head">
        <h3 className="v2-photo-detail__title"><T m={"Texte alternatif · photo {0}"} v0={position + 1} /></h3>
        <div className="v2-photo-detail__actions">
          {/* Always rendered: a button that vanished or was disabled under the keyboard would lose focus. */}
          <Button variant="ghost" aria-disabled={position === 0} onClick={() => { if (position > 0) onPrimary(current.key) }}>{position === 0 ? <T m={"Photo principale"} /> : <T m={"Définir comme principale"} />}</Button>
          <Button variant="ghost" icon="caret-left" aria-disabled={position === 0} onClick={() => onMove(current.key, -1)}><T>Déplacer avant</T></Button>
          <Button variant="ghost" icon="caret-right" aria-disabled={position === photos.length - 1} onClick={() => onMove(current.key, 1)}><T>Déplacer après</T></Button>
          <Button variant="ghost" icon="arrows-clockwise" onClick={() => replaceRef.current?.click()}><T>Remplacer</T></Button>
          <input
            ref={replaceRef}
            className="v2-sr-only"
            type="file"
            accept={photoAccept}
            tabIndex={-1}
            aria-hidden="true"
            aria-label={ts('Fichier de remplacement de {0}', [current.name])}
            onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) onReplace(current.key, file); event.currentTarget.value = '' }}
          />
          <Button variant="ghost" icon="x" onClick={() => removeWithFocus(current.key)}><T>Retirer</T></Button>
        </div>
      </div>
      <p className="v2-photo-detail__help"><T>Lu par les lecteurs d’écran. Requis en français et en arabe pour publier.</T></p>
      <div className="v2-editor__columns">
        <TextField id="product-altFr" name="altFr" value={current.altFr} error={errors.altFr} onChange={(event) => onDescribe(current.key, 'altFr', event.currentTarget.value)} label="Description de la photo" language="fr" maxLength={fieldLimits.alt} counter help="Décrivez le bijou tel qu’il apparaît : matière, pierre, angle." />
        <ArabicField id="product-altAr" name="altAr" value={current.altAr} error={errors.altAr} onChange={(event) => onDescribe(current.key, 'altAr', event.currentTarget.value)} label="Description de la photo" maxLength={fieldLimits.alt} counter help="Requise pour publier. Saisie de droite à gauche." />
      </div>
    </div>}

    <Alert tone="info" live="off" title="Photos de démonstration"><T>Les photos de démonstration sont générées par IA et ne sont pas validées pour une diffusion publique.</T></Alert>
  </section>
}
