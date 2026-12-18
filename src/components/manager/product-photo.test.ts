import { describe, expect, it } from 'vitest'

import { photoFileError, photoSizeError, safeUploadName } from './product-photo'

// The file-name rule of src/cms/image-validation.ts, which imports sharp and is server-only.
const serverName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/

describe('photoFileError', () => {
  it('accepts the three formats up to 4 MB', () => {
    expect(photoFileError({ name: 'a.jpg', type: 'image/jpeg', size: 4_000_000 })).toBeUndefined()
    expect(photoFileError({ name: 'a.png', type: 'image/png', size: 1 })).toBeUndefined()
    expect(photoFileError({ name: 'a.webp', type: 'image/webp', size: 1 })).toBeUndefined()
  })

  it('names a refused format in the design\'s words', () => {
    expect(photoFileError({ name: 'IMG_2041.HEIC', type: 'image/heic', size: 1 })).toBe('Format refusé (HEIC). Utilisez JPEG, PNG ou WebP.')
    expect(photoFileError({ name: 'photo', type: '', size: 1 })).toBe('Format refusé. Utilisez JPEG, PNG ou WebP.')
  })

  it('states the real weight, rounded up', () => {
    expect(photoFileError({ name: 'a.jpg', type: 'image/jpeg', size: 9_200_000 })).toBe('Fichier trop lourd : 9,2 Mo. Maximum 4 Mo.')
    expect(photoFileError({ name: 'a.jpg', type: 'image/jpeg', size: 4_000_001 })).toBe('Fichier trop lourd : 4,1 Mo. Maximum 4 Mo.')
    expect(photoFileError({ name: 'a.jpg', type: 'image/jpeg', size: 0 })).toBe('Ce fichier est vide.')
  })
})

describe('photoSizeError', () => {
  it('applies the server limits', () => {
    expect(photoSizeError(400, 400)).toBeUndefined()
    expect(photoSizeError(4000, 6000)).toBeUndefined()
    expect(photoSizeError(320, 240)).toBe('Image trop petite : 320 × 240 px. Minimum 400 px de côté.')
    expect(photoSizeError(8001, 400)).toContain('Maximum 8 000 px')
    expect(photoSizeError(6000, 6000)).toContain('24 millions de pixels')
  })
})

describe('safeUploadName', () => {
  it.each([
    ['etoile-carre.jpg', 'image/jpeg', 'etoile-carre.jpg'],
    ['Bague étoile (2).JPEG', 'image/jpeg', 'Bague-etoile-2.jpeg'],
    ['خاتم.png', 'image/png', 'photo.png'],
    ['..hidden', 'image/png', 'photo.png'],
    ['a.b.c.webp', 'image/webp', 'a-b-c.webp'],
    ['no-extension', 'image/jpeg', 'no-extension.jpg'],
    ['mismatch.png', 'image/jpeg', 'mismatch.jpg'],
    [`${'x'.repeat(300)}.png`, 'image/png', `${'x'.repeat(100)}.png`],
  ])('%s', (name, type, safe) => {
    const result = safeUploadName(name, type)
    expect(result).toBe(safe)
    expect(result).toMatch(serverName)
    expect(result).not.toContain('..')
  })
})
