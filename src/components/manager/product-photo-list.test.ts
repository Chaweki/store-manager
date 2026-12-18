import { describe, expect, it } from 'vitest'

import { descriptionStatus, firstMissingDescription, makePrimary, movePhoto, nextToUpload, photoListError, photosPayload, photosSignature, placePhoto, placesLeft, readyPhotos, restorePhoto, uploadsPending, withoutPhoto, type EditorPhoto } from './product-photo-list'

const photo = (key: string, change: Partial<EditorPhoto> = {}): EditorPhoto => ({ key, name: `${key}.jpg`, status: 'ready', id: key.charCodeAt(0), altFr: `FR ${key}`, altAr: `AR ${key}`, ...change })
const keys = (photos: EditorPhoto[]) => photos.map((entry) => entry.key).join('')
const list = [photo('a'), photo('b'), photo('c')]

describe('order', () => {
  it('moves one place at a time and stops at the ends', () => {
    expect(keys(movePhoto(list, 'b', -1))).toBe('bac')
    expect(keys(movePhoto(list, 'b', 1))).toBe('acb')
    expect(movePhoto(list, 'a', -1)).toBe(list)
    expect(movePhoto(list, 'c', 1)).toBe(list)
    expect(movePhoto(list, 'z', 1)).toBe(list)
  })

  it('a dragged photo takes the place of the one under it, either way', () => {
    expect(keys(placePhoto(list, 'a', 'c'))).toBe('bca')
    expect(keys(placePhoto(list, 'c', 'a'))).toBe('cab')
    expect(placePhoto(list, 'a', 'a')).toBe(list)
  })

  it('"Définir comme principale" makes it first and keeps the others in order', () => {
    expect(keys(makePrimary(list, 'c'))).toBe('cab')
    expect(keys(makePrimary(list, 'a'))).toBe('abc')
  })

  it('a removal can be undone, back in place', () => {
    const removed = withoutPhoto(list, 'b')
    expect(keys(removed)).toBe('ac')
    expect(keys(restorePhoto(removed, list[1], 1))).toBe('abc')
    expect(keys(restorePhoto([], list[1], 5))).toBe('b')
  })
})

describe('places', () => {
  it('counts ten, and a refused file uses none', () => {
    expect(placesLeft(list)).toBe(7)
    expect(placesLeft([...list, photo('x', { status: 'refused' })])).toBe(7)
    expect(placesLeft(Array.from({ length: 12 }, (_, entry) => photo(`p${entry}`)))).toBe(0)
  })
})

describe('uploads', () => {
  it('takes the next file in order, one at a time', () => {
    const file = new File(['x'], 'x.jpg')
    const queue = [photo('a'), photo('b', { status: 'uploading', file }), photo('c', { status: 'uploading', file })]
    expect(nextToUpload(queue)?.key).toBe('b')
    expect(nextToUpload([photo('b', { status: 'uploading', file, progress: 40 }), photo('c', { status: 'uploading', file })])?.key).toBe('c')
    expect(uploadsPending(queue)).toBe(2)
  })

  it('a save waits for everything on its way, and for a file that needs an answer', () => {
    expect(photoListError(list)).toBeUndefined()
    expect(photoListError([...list, photo('x', { status: 'checking' })])).toMatch(/en cours/)
    expect(photoListError([...list, photo('x', { status: 'verifying' })])).toMatch(/en cours/)
    expect(photoListError([...list, photo('x', { status: 'failed' })])).toBe('x.jpg : réessayez ou retirez cette photo.')
    expect(photoListError([...list, photo('x', { status: 'refused' })])).toBe('x.jpg : réessayez ou retirez cette photo.')
  })
})

describe('the save', () => {
  it('sends only confirmed photos, in order, with trimmed descriptions', () => {
    const photos = [photo('b', { altFr: '  Une  ' }), photo('x', { status: 'failed' }), photo('a')]
    expect(photosPayload(photos)).toEqual([{ id: 98, altFr: 'Une', altAr: 'AR b' }, { id: 97, altFr: 'FR a', altAr: 'AR a' }])
    expect(readyPhotos(photos)).toHaveLength(2)
  })

  it('never sends a ready photo without an id', () => {
    expect(photosPayload([photo('a', { id: undefined })])).toEqual([])
  })

  it('sees a reorder and a description change as unsaved, and a refused file as nothing to save', () => {
    const saved = photosSignature(list)
    expect(photosSignature(movePhoto(list, 'b', 1))).not.toBe(saved)
    expect(photosSignature([{ ...list[0], altAr: 'Autre' }, list[1], list[2]])).not.toBe(saved)
    expect(photosSignature([...list, photo('x', { status: 'refused' })])).toBe(saved)
  })
})

describe('descriptions', () => {
  it('states what is missing, in the design\'s words', () => {
    expect(descriptionStatus({ altFr: 'Une', altAr: 'واحد' })).toEqual({ label: 'Texte alternatif FR · AR', complete: true })
    expect(descriptionStatus({ altFr: 'Une', altAr: ' ' })).toEqual({ label: 'Alt arabe manquant', complete: false })
    expect(descriptionStatus({ altFr: '', altAr: 'واحد' })).toEqual({ label: 'Alt français manquant', complete: false })
    expect(descriptionStatus({ altFr: '', altAr: '' })).toEqual({ label: 'Alt à saisir', complete: false })
  })

  it('finds the first photo missing one', () => {
    const photos = [photo('a'), photo('b', { altAr: '' }), photo('c', { altAr: '' })]
    expect(firstMissingDescription(photos, 'altAr')?.key).toBe('b')
    expect(firstMissingDescription(photos, 'altFr')).toBeUndefined()
  })
})
