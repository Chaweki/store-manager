'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { photoDecodeError, photoFileError } from './product-photo'
import { makePrimary, maxEditorPhotos, movePhoto, nextToUpload, photosSignature, placePhoto, placesLeft, restorePhoto, updatePhoto, withoutPhoto, type EditorPhoto } from './product-photo-list'
import { uploadPhoto } from './product-photo-upload'

export type SavedPhoto = { id: number; name?: string; altFr: string; altAr: string }

const savedKey = (id: number) => `saved-${id}`
const fromSaved = ({ id, name, altFr, altAr }: SavedPhoto): EditorPhoto => ({ key: savedKey(id), id, name: name ?? `Photo ${id}`, status: 'ready', attached: true, altFr, altAr })

/** The editor's photos: chosen files are checked, then sent one at a time; nothing is attached until the product is saved. */
export function useProductPhotos(saved: SavedPhoto[]) {
  const [photos, setPhotos] = useState<EditorPhoto[]>(() => saved.map(fromSaved))
  const [baseline, setBaseline] = useState<EditorPhoto[]>(() => saved.map(fromSaved))
  const [selected, setSelected] = useState<string | null>(() => saved[0] ? savedKey(saved[0].id) : null)
  const [announcement, setAnnouncement] = useState('')
  const counter = useRef(0)
  const active = useRef<{ key: string; abort: () => void } | null>(null)
  const urls = useRef(new Set<string>())
  // Sent, then removed before any save attached them: left in the private library.
  const staged = useRef(new Set<number>())
  // Mirrors `photos` for the checks that run after an await.
  const latest = useRef(photos)
  useEffect(() => { latest.current = photos }, [photos])

  useEffect(() => {
    const created = urls.current
    return () => {
      active.current?.abort()
      for (const url of created) URL.revokeObjectURL(url)
    }
  }, [])

  const newKey = () => `chosen-${++counter.current}`

  // One upload at a time: the server takes one file per request, and storage names must not race.
  useEffect(() => {
    if (active.current) return
    const next = nextToUpload(photos)
    if (!next?.file) return
    const { key, file, name } = next
    const upload = uploadPhoto(file, (percent) => setPhotos((list) => updatePhoto(list, key, percent >= 100 ? { status: 'verifying', progress: 100 } : { progress: percent })))
    active.current = { key, abort: upload.abort }
    void Promise.resolve().then(() => setPhotos((list) => updatePhoto(list, key, { progress: 0 })))
    void upload.result.then((outcome) => {
      active.current = null
      if (outcome.ok) {
        setAnnouncement(`${name} : photo prête.`)
        setPhotos((list) => {
          // Removed while it was on its way: the file is not wanted.
          if (!list.some((photo) => photo.key === key)) staged.current.add(outcome.id)
          return updatePhoto(list, key, { status: 'ready', id: outcome.id, file: undefined, progress: undefined, name: outcome.name })
        })
      } else if (!outcome.aborted) {
        setAnnouncement(`${name} : ${outcome.message}`)
        setPhotos((list) => updatePhoto(list, key, { status: 'failed', progress: undefined, message: outcome.message }))
      } else {
        setPhotos((list) => [...list])
      }
    })
  }, [photos])

  const checkFile = useCallback(async (key: string, file: File) => {
    const refused = photoFileError(file)
    const unreadable = refused ?? await photoDecodeError(file)
    if (unreadable) {
      setPhotos((list) => updatePhoto(list, key, { status: 'refused', message: unreadable, file: undefined }))
      setAnnouncement(`${file.name} : ${unreadable}`)
      return false
    }
    const url = URL.createObjectURL(file)
    urls.current.add(url)
    setPhotos((list) => updatePhoto(list, key, { status: 'uploading', url, file, progress: undefined }))
    return true
  }, [])

  /** New files join the end of the list. Files beyond the tenth are refused one by one, and an earlier refusal is cleared. */
  async function choose(files: FileList | File[] | null) {
    if (!files || files.length === 0) return
    const chosen = Array.from(files)
    const current = latest.current.filter((photo) => photo.status !== 'refused')
    let left = placesLeft(current)
    const added = chosen.map((file): EditorPhoto => {
      const fits = left > 0
      if (fits) left -= 1
      return fits
        ? { key: newKey(), name: file.name, status: 'checking', altFr: '', altAr: '' }
        : { key: newKey(), name: file.name, status: 'refused', message: `Un bijou peut avoir ${maxEditorPhotos} photos au plus. Retirez-en une pour ajouter celle-ci.`, altFr: '', altAr: '' }
    })
    setPhotos([...current, ...added])
    const firstNew = added.find((photo) => photo.status === 'checking')
    if (firstNew && !current.some((photo) => photo.key === selected)) setSelected(firstNew.key)
    // In order, so the queue follows the owner's choice.
    for (const [index, file] of chosen.entries()) {
      if (added[index].status === 'checking') await checkFile(added[index].key, file)
    }
  }

  function retry(key: string) {
    const photo = latest.current.find((entry) => entry.key === key)
    if (!photo?.file) return
    setPhotos((list) => updatePhoto(list, key, { status: 'uploading', progress: undefined, message: undefined }))
  }

  /** Selection is local until the product is saved; the server rechecks ownership. */
  function addExisting(chosen: { id: number; filename: string }[]) {
    const first = chosen.find((photo) => !latest.current.some((current) => current.id === photo.id))
    if (first && placesLeft(latest.current) > 0) setSelected(savedKey(first.id))
    setPhotos((current) => {
      const ids = new Set(current.flatMap((photo) => photo.id ? [photo.id] : []))
      const added = chosen.filter((photo) => {
        if (ids.has(photo.id)) return false
        ids.add(photo.id)
        return true
      }).slice(0, placesLeft(current)).map((photo): EditorPhoto => ({
        key: savedKey(photo.id), id: photo.id, name: photo.filename, status: 'ready', attached: true, altFr: '', altAr: '',
      }))
      return [...current, ...added]
    })
    setAnnouncement('Sélection ajoutée. Enregistrez le bijou pour confirmer les photos.')
  }

  /** Takes a photo off the list. A confirmed, never-attached one stays held until the save. Returns how to put it back. */
  function remove(key: string) {
    const position = latest.current.findIndex((photo) => photo.key === key)
    const photo = latest.current[position]
    if (!photo) return null
    if (active.current?.key === key) active.current.abort()
    const next = withoutPhoto(latest.current, key)
    if (photo.id && !photo.attached) staged.current.add(photo.id)
    setPhotos(next)
    if (selected === key) {
      const neighbour = next[Math.min(position, next.length - 1)]
      setSelected(neighbour?.status === 'ready' ? neighbour.key : next.find((entry) => entry.status === 'ready')?.key ?? null)
    }
    const undoable = photo.status === 'ready'
    return {
      photo,
      undo: undoable ? () => {
        if (photo.id) staged.current.delete(photo.id)
        setPhotos((list) => restorePhoto(list, photo, position))
        setSelected(key)
        setAnnouncement(`${photo.name} : photo remise à sa place.`)
      } : undefined,
    }
  }

  /** The new photo takes the same place, with empty descriptions: they described the old picture. */
  async function replace(key: string, file: File) {
    const position = latest.current.findIndex((photo) => photo.key === key)
    const old = latest.current[position]
    if (!old) return
    const added: EditorPhoto = { key: newKey(), name: file.name, status: 'checking', altFr: '', altAr: '' }
    if (old.id && !old.attached) staged.current.add(old.id)
    setPhotos((list) => list.map((photo) => photo.key === key ? added : photo))
    setSelected(added.key)
    setAnnouncement(`${old.name} : remplacée par ${file.name}.`)
    await checkFile(added.key, file)
  }

  function describe(key: string, language: 'altFr' | 'altAr', value: string) {
    setPhotos((list) => updatePhoto(list, key, { [language]: value }))
  }

  function move(key: string, delta: number) {
    const next = movePhoto(latest.current, key, delta)
    if (next === latest.current) return
    setPhotos(next)
    const place = next.findIndex((photo) => photo.key === key) + 1
    setAnnouncement(`${next[place - 1].name} : position ${place} sur ${next.length}.`)
  }

  function place(key: string, targetKey: string) {
    const next = placePhoto(latest.current, key, targetKey)
    if (next === latest.current) return
    setPhotos(next)
    const position = next.findIndex((photo) => photo.key === key) + 1
    setAnnouncement(`${next[position - 1].name} : position ${position} sur ${next.length}.`)
  }

  function setPrimary(key: string) {
    const next = makePrimary(latest.current, key)
    setPhotos(next)
    setAnnouncement(`${next[0].name} : photo principale.`)
  }

  function discardHeld() {
    // Unattached uploads stay in the private library; deletion is deferred.
    staged.current.clear()
  }

  /** A confirmed save: what is on the list is attached; unused uploads stay private. */
  function markSaved() {
    const saved = latest.current.map((photo) => photo.status === 'ready' ? { ...photo, attached: true } : photo)
    setPhotos(saved)
    setBaseline(saved.filter((photo) => photo.status === 'ready'))
    discardHeld()
  }

  /** "Annuler les modifications": back to the last save. Uploaded photos stay private. */
  function resetToSaved() {
    active.current?.abort()
    for (const photo of latest.current) if (photo.id && !photo.attached) staged.current.add(photo.id)
    setPhotos(baseline)
    setSelected(baseline[0]?.key ?? null)
    discardHeld()
  }

  return {
    photos,
    selected,
    announcement,
    dirty: photosSignature(photos) !== photosSignature(baseline),
    select: setSelected,
    choose,
    addExisting,
    retry,
    remove,
    replace,
    describe,
    move,
    place,
    setPrimary,
    markSaved,
    resetToSaved,
    discardHeld,
  }
}
