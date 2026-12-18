import { describe, expect, it } from 'vitest'
import sharp from 'sharp'

import { validateImageUpload } from './image-validation'
import { OwnerFacingError } from './owner-facing-error'

describe('image upload validation', () => {
  it('decodes an actual image and rejects mismatched metadata or path names', async () => {
    const data = await sharp({ create: { width: 400, height: 400, channels: 3, background: 'white' } }).png().toBuffer()
    const file = { data, size: data.length, name: 'photo.png', mimetype: 'image/png' }
    await expect(validateImageUpload(file)).resolves.toBeUndefined()
    await expect(validateImageUpload({ ...file, name: '../photo.png' })).rejects.toThrow()
    await expect(validateImageUpload({ ...file, mimetype: 'image/jpeg' })).rejects.toThrow()
    await expect(validateImageUpload({ ...file, data: data.subarray(0, data.length - 20), size: data.length - 20 })).rejects.toThrow()
  })
  it('replaces decoder errors with one owner-facing message', async () => {
    const data = Buffer.from('not an image')
    const result = validateImageUpload({ data, size: data.length, name: 'photo.jpg', mimetype: 'image/jpeg' })
    await expect(result).rejects.toBeInstanceOf(OwnerFacingError)
    await expect(result).rejects.toThrow('Upload a valid JPEG, PNG or WebP image between 400 and 8000 pixels per side')
  })
})
