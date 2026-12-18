// The editor's list of photos, in order, the first being the primary. Pure, so the
// rules are tested without a browser. Nothing here talks to the server, and nothing here
// claims an upload the server has not confirmed.

export const maxEditorPhotos = 10

export type EditorPhoto = {
  /** Stable for the life of the form; a server id is not known until the upload is confirmed. */
  key: string
  name: string
  status: 'checking' | 'uploading' | 'verifying' | 'ready' | 'failed' | 'refused'
  /** The stored photo, once the server confirmed it. */
  id?: number
  /** Already on the product when the form opened or last saved. Removing it keeps its file. */
  attached?: boolean
  /** The chosen file while it is not confirmed, for a retry. */
  file?: File
  /** The browser's preview of a chosen file. */
  url?: string
  /** Bytes sent, in percent; absent when the browser reports none. */
  progress?: number
  message?: string
  altFr: string
  altAr: string
}

const index = (photos: EditorPhoto[], key: string) => photos.findIndex((photo) => photo.key === key)

/** A refused file is shown for its message, and does not use a place. */
export const placesUsed = (photos: EditorPhoto[]) => photos.filter((photo) => photo.status !== 'refused').length
export const placesLeft = (photos: EditorPhoto[]) => Math.max(0, maxEditorPhotos - placesUsed(photos))

export function movePhoto(photos: EditorPhoto[], key: string, delta: number): EditorPhoto[] {
  const from = index(photos, key)
  const to = from + delta
  if (from < 0 || to < 0 || to >= photos.length) return photos
  const next = [...photos]
  const [photo] = next.splice(from, 1)
  next.splice(to, 0, photo)
  return next
}

/** Places a dragged photo where the one under it was. */
export function placePhoto(photos: EditorPhoto[], key: string, targetKey: string): EditorPhoto[] {
  const from = index(photos, key)
  const to = index(photos, targetKey)
  if (from < 0 || to < 0 || from === to) return photos
  return movePhoto(photos, key, to - from)
}

/** "Définir comme principale": the primary is the first photo. */
export const makePrimary = (photos: EditorPhoto[], key: string) => movePhoto(photos, key, -index(photos, key))

export const updatePhoto = (photos: EditorPhoto[], key: string, change: Partial<EditorPhoto>) => photos.map((photo) => photo.key === key ? { ...photo, ...change } : photo)

export const withoutPhoto = (photos: EditorPhoto[], key: string) => photos.filter((photo) => photo.key !== key)

/** Back where it was, or last if the list has since shrunk. */
export function restorePhoto(photos: EditorPhoto[], photo: EditorPhoto, position: number): EditorPhoto[] {
  const next = [...photos]
  next.splice(Math.min(position, next.length), 0, photo)
  return next
}

/** The next upload, in the owner's order: one at a time, because the server takes one file per request. */
export const nextToUpload = (photos: EditorPhoto[]) => photos.find((photo) => photo.status === 'uploading' && photo.progress === undefined && photo.file)

export const uploadsPending = (photos: EditorPhoto[]) => photos.filter((photo) => photo.status === 'checking' || photo.status === 'uploading' || photo.status === 'verifying').length

export const readyPhotos = (photos: EditorPhoto[]) => photos.filter((photo): photo is EditorPhoto & { id: number } => photo.status === 'ready' && typeof photo.id === 'number')

/** What the save sends: the order is the array's. */
export const photosPayload = (photos: EditorPhoto[]) => readyPhotos(photos).map(({ id, altFr, altAr }) => ({ id, altFr: altFr.trim(), altAr: altAr.trim() }))

/** For "unsaved changes": what a save would change. */
export const photosSignature = (photos: EditorPhoto[]) => JSON.stringify(photos.filter((photo) => photo.status !== 'refused').map(({ key, altFr, altAr }) => [key, altFr.trim(), altAr.trim()]))

/** Why the list cannot be saved yet: something still on its way, or a file that needs an answer. */
export function photoListError(photos: EditorPhoto[]): string | undefined {
  if (uploadsPending(photos) > 0) return 'Envoi des photos en cours. Réessayez dans un instant.'
  const stopped = photos.find((photo) => photo.status === 'failed' || photo.status === 'refused')
  return stopped ? `${stopped.name} : réessayez ou retirez cette photo.` : undefined
}

export const firstMissingDescription = (photos: EditorPhoto[], language: 'altFr' | 'altAr') => readyPhotos(photos).find((photo) => !photo[language].trim())

/** "Texte alternatif FR · AR", "Alt arabe manquant" or "Alt à saisir". */
export function descriptionStatus(photo: Pick<EditorPhoto, 'altFr' | 'altAr'>): { label: string; complete: boolean } {
  const fr = Boolean(photo.altFr.trim())
  const ar = Boolean(photo.altAr.trim())
  if (fr && ar) return { label: 'Texte alternatif FR · AR', complete: true }
  if (fr) return { label: 'Alt arabe manquant', complete: false }
  if (ar) return { label: 'Alt français manquant', complete: false }
  return { label: 'Alt à saisir', complete: false }
}
