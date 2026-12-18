'use client'

import Image from 'next/image'
import { useEffect, useMemo, useState } from 'react'

import { pickableBy } from '@/cms/media-usage-model'
import type { LibraryPhoto } from '@/lib/manager-media'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Content } from './i18n/Content'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

const perPage = 24

export function PhotoPicker({ productId, selectedIds, capacity, onClose, onAdd }: {
  productId: number | null
  selectedIds: number[]
  capacity: number
  onClose: () => void
  onAdd: (photos: LibraryPhoto[]) => void
}) {
  const ts = useTs()
  const [photos, setPhotos] = useState<LibraryPhoto[] | null>(null)
  const [error, setError] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [chosen, setChosen] = useState<number[]>([])

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/manager/api/media', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('library unavailable')
        return await response.json() as { photos: LibraryPhoto[] }
      })
      .then((body) => setPhotos(body.photos))
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [])

  const available = useMemo(() => (photos ?? []).filter((photo) =>
    !selectedIds.includes(photo.id) && pickableBy({ references: photo.references, owner: photo.owner, deleting: photo.state === 'deleting' }, productId)
      && photo.filename.toLocaleLowerCase('fr').includes(query.trim().toLocaleLowerCase('fr')),
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [photos, selectedIds, productId, query])
  const pages = Math.max(1, Math.ceil(available.length / perPage))
  const currentPage = Math.min(page, pages)
  const visible = available.slice((currentPage - 1) * perPage, currentPage * perPage)

  function toggle(id: number) {
    setChosen((previous) => previous.includes(id) ? previous.filter((entry) => entry !== id) : previous.length < capacity ? [...previous, id] : previous)
  }

  return <Dialog open onClose={onClose} title="Choisir dans la photothèque" className="v2-picker" description={`Choisissez jusqu’à ${capacity} photo${capacity === 1 ? '' : 's'}. Les photos déjà utilisées par un autre bijou ne sont pas proposées.`} actions={<>
    <Button onClick={onClose}><T>Annuler</T></Button>
    <Button variant="primary" disabled={!chosen.length} onClick={() => { onAdd(chosen.flatMap((id) => (photos ?? []).filter((photo) => photo.id === id))); onClose() }}><T m={"Ajouter la sélection ({0})"} v0={chosen.length} /></Button>
  </>}>
    <label className="v2-picker__search"><T>Rechercher une photo</T> <input type="search" dir="auto" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} /></label>
    {error ? <p role="alert"><T>Impossible de charger la photothèque. Fermez cette fenêtre et réessayez.</T></p> : !photos ? <p role="status"><T>Chargement des photos…</T></p> : <>
      <p aria-live="polite"><T m={"{0} photo{1} disponible{2}"} v0={available.length} v1={available.length === 1 ? '' : 's'} v2={available.length === 1 ? '' : 's'} /></p>
      {visible.length ? <ul className="v2-picker__grid">{visible.map((photo) => <li key={photo.id}><label className="v2-picker__item"><input type="checkbox" checked={chosen.includes(photo.id)} disabled={!chosen.includes(photo.id) && chosen.length >= capacity} onChange={() => toggle(photo.id)} /><Image unoptimized src={`/jewelry-media/${photo.id}?preview=1&size=thumb`} width={160} height={120} alt="" /><span><Content>{photo.filename}</Content></span></label></li>)}</ul> : <p><T>Aucune photo disponible pour cette recherche.</T></p>}
      <nav className="v2-library__pagination" aria-label={ts("Pagination des photos")}><button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><T>Précédent</T></button><span><T m={"Page {0} sur {1}"} v0={currentPage} v1={pages} /></span><button type="button" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}><T>Suivant</T></button></nav>
    </>}
  </Dialog>
}
