'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useMemo, useRef, useState, type ChangeEvent } from 'react'

import type { PhotoState } from '@/cms/media-usage-model'
import type { LibraryPhoto } from '@/lib/manager-media'
import { photoAccept, photoFileError, safeUploadName } from './product-photo'
import { Dialog } from './v2/Dialog'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

const labels: Record<PhotoState, string> = {
  public: 'En vitrine', published: 'Bijou publié', draft: 'Brouillon', history: 'Historique',
  removed: 'Retirée', recent: 'Envoi récent', unattached: 'Non attachée', deleting: 'Suppression inachevée',
}
const perPage = 24

function LibraryImage({ photo, thumbnail }: { photo: LibraryPhoto; thumbnail?: boolean }) {
  const ts = useTs()
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="v2-library__image-error" role="img" aria-label={ts("Aperçu indisponible")}><T>Aperçu indisponible</T></span>
  return <Image unoptimized src={`/jewelry-media/${photo.id}?preview=1${thumbnail ? '&size=thumb' : ''}`} width={thumbnail ? 260 : 720} height={thumbnail ? 200 : 540} alt="" onError={() => setFailed(true)} />
}

export function PhotoLibrary({ initialPhotos }: { initialPhotos: LibraryPhoto[] | null }) {
  const ts = useTs()
  const [photos, setPhotos] = useState(initialPhotos)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('newest')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<LibraryPhoto | null>(null)
  const [activeId, setActiveId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase('fr')
    return (photos ?? []).filter((photo) => (filter === 'all' || photo.state === filter) && (!search || [photo.filename, ...Object.values(photo.productNames)].some((value) => value.toLocaleLowerCase('fr').includes(search))))
      .sort((a, b) => sort === 'name' ? a.filename.localeCompare(b.filename, 'fr') : sort === 'oldest' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt))
  }, [photos, query, filter, sort])
  const pages = Math.max(1, Math.ceil(filtered.length / perPage))
  const currentPage = Math.min(page, pages)
  const visible = filtered.slice((currentPage - 1) * perPage, currentPage * perPage)
  const activePhoto = visible.find((photo) => photo.id === activeId) ?? visible[0]
  const activeProducts = new Set(activePhoto?.references.map((reference) => reference.product) ?? []).size

  async function refresh() {
    const response = await fetch('/manager/api/media', { cache: 'no-store' })
    if (!response.ok) throw new Error('library unavailable')
    const body = await response.json() as { photos: LibraryPhoto[] }
    setPhotos(body.photos)
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return
    setBusy(true)
    setMessage('')
    let added = 0
    try {
      for (const file of files) {
        const error = photoFileError(file)
        if (error) throw new Error(error)
        const body = new FormData()
        body.set('photo', new File([file], safeUploadName(file.name, file.type), { type: file.type }))
        const response = await fetch('/manager/api/photos', { method: 'POST', body }).catch(() => null)
        // Thrown as the status text, so it is a catalogued built message (the file name stays as typed).
        const unconfirmed = `Impossible de confirmer l’envoi de ${file.name}. Vérifiez la photothèque avant de réessayer.`
        if (!response || !response.ok) throw new Error(unconfirmed)
        added += 1
      }
      setMessage(`${added} photo${added > 1 ? 's' : ''} ajoutée${added > 1 ? 's' : ''}.`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'L’envoi a échoué. Réessayez.')
    } finally {
      try { await refresh() } catch { setMessage('Impossible de recharger la photothèque. Actualisez la page.') }
      setBusy(false)
    }
  }

  return <div className="v2-library">
    <div className="v2-list__head">
      <div className="v2-list__titles"><h1 className="v2-list__title"><T>Photothèque</T></h1><p className="v2-list__count">{photos ? <T m={"{0} photo{1} · bibliothèque privée"} v0={photos.length} v1={photos.length === 1 ? '' : 's'} /> : <T m={"Photothèque indisponible"} />}</p></div>
      <div className="v2-library__actions"><button type="button" className="v2-library__button" disabled={busy} onClick={() => input.current?.click()}>{busy ? <T m={"Envoi en cours…"} /> : <T m={"Enregistrer des photos"} />}</button><input ref={input} className="v2-sr-only" tabIndex={-1} type="file" accept={photoAccept} multiple onChange={(event) => void upload(event)} aria-label={ts("Choisir des photos")} /></div>
    </div>
    <p role="status" aria-live="polite"><T>{message}</T></p>
    {!photos ? <div role="alert"><T>Impossible de charger les photos.</T> <button type="button" onClick={() => void refresh().catch(() => setMessage('Impossible de recharger la photothèque.'))}><T>Réessayer</T></button></div> : <>
      <div className="v2-library__toolbar">
        <label><T>Rechercher</T> <input type="search" dir="auto" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} placeholder={ts("Rechercher un fichier ou un bijou")} /></label>
        <label><T>Utilisation</T> <select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1) }}><option value="all"><T>Toutes</T></option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{ts(label)}</option>)}</select></label>
        <label><T>Trier</T> <select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1) }}><option value="newest"><T>Plus récentes</T></option><option value="oldest"><T>Plus anciennes</T></option><option value="name"><T>Nom du fichier</T></option></select></label>
        <div className="v2-library__views" role="group" aria-label={ts("Affichage")}><button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')}><T>Grille</T></button><button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><T>Liste</T></button></div>
      </div>
      <p aria-live="polite"><T m={"{0} résultat{1}"} v0={filtered.length} v1={filtered.length === 1 ? '' : 's'} /></p>
      {visible.length === 0 ? <p className="v2-library__empty"><T>Aucune photo ne correspond à votre recherche.</T></p> : <div className={`v2-library__body v2-library__body--${view}`}><ul className={`v2-library__items v2-library__items--${view}`}>{visible.map((photo) => <li key={photo.id}><button type="button" className="v2-library__item" onClick={() => { setActiveId(photo.id); setSelected(photo) }} aria-label={ts('Aperçu de {0}', [photo.filename])}><LibraryImage photo={photo} thumbnail /><span><strong><Content>{photo.filename}</Content></strong><small><T>{labels[photo.state]}</T></small></span></button></li>)}</ul>{view === 'grid' && activePhoto && <aside className="v2-library__side" aria-label={ts("Photo sélectionnée")}><LibraryImage key={activePhoto.id} photo={activePhoto} thumbnail /><h2><Content>{activePhoto.filename}</Content></h2><p><T>{labels[activePhoto.state]}</T></p><p>{activePhoto.width && activePhoto.height ? <T m={"{0} × {1} px"} v0={activePhoto.width} v1={activePhoto.height} /> : <T m={"Dimensions indisponibles"} />}</p><p>{activeProducts ? <T m={"Utilisée par {0} bijou{1}"} v0={activeProducts} v1={activeProducts === 1 ? '' : 'x'} /> : <T m={"Aucune utilisation enregistrée"} />}</p><button type="button" onClick={() => setSelected(activePhoto)}><T>Voir la photo</T></button><p><T>Suppression indisponible.</T></p></aside>}</div>}
      <nav className="v2-library__pagination" aria-label={ts("Pagination")}><button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><T>Précédent</T></button><span><T m={"Page {0} sur {1}"} v0={currentPage} v1={pages} /></span><button type="button" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}><T>Suivant</T></button></nav>
      <p className="v2-list__note"><T>Les photos restent privées tant qu’un bijou ne les rend pas visibles. La suppression des fichiers est indisponible.</T></p>
    </>}
    <Dialog open={selected !== null} onClose={() => setSelected(null)} title={selected?.filename ?? 'Aperçu'} className="v2-library__dialog" actions={<button type="button" onClick={() => setSelected(null)}><T>Fermer</T></button>}>
      {selected && <div className="v2-library__detail"><LibraryImage key={selected.id} photo={selected} /><div><p><T>{labels[selected.state]}</T></p><p>{selected.width && selected.height ? <T m={"{0} × {1} px"} v0={selected.width} v1={selected.height} /> : <T m={"Dimensions indisponibles"} />}</p><h3><T>Utilisation</T></h3>{selected.references.length ? <ul>{selected.references.map((reference, index) => <li key={`${reference.product}-${reference.place}-${index}`}>{selected.productNames[reference.product] ? <Link href={`/manager/${reference.product}`}><Content>{selected.productNames[reference.product]}</Content></Link> : <T m={"Bijou indisponible"} />} · {reference.place === 'main' ? <T m={"version principale"} /> : reference.place === 'latest' ? <T m={"dernière version"} /> : <T m={"version antérieure"} />}{reference.altFr && <p><Content>{reference.altFr}</Content></p>}{reference.altAr && <p lang="ar" dir="rtl"><Content>{reference.altAr}</Content></p>}</li>)}</ul> : <p><T>Aucune utilisation enregistrée.</T></p>}<p><T>Suppression indisponible.</T></p></div></div>}
    </Dialog>
  </div>
}
