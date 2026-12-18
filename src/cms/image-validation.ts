import sharp from 'sharp'

import { OwnerFacingError } from './owner-facing-error'

const MAX_BYTES = 4_000_000
// What a function can answer on the hosted platform (4.5 MB), with room for headers.
const MAX_STORED_BYTES = 4_400_000
const extensions: Record<string, readonly string[]> = { jpeg: ['jpg', 'jpeg'], png: ['png'], webp: ['webp'] }
const invalidImage = 'Upload a valid JPEG, PNG or WebP image between 400 and 8000 pixels per side'

export async function validateImageUpload(file: { data: Buffer; size: number; name: string; mimetype: string }): Promise<void> {
  if (!Buffer.isBuffer(file.data) || file.size === 0 || file.size > MAX_BYTES || file.data.length !== file.size) throw new OwnerFacingError('Image is empty, incomplete or exceeds 4 MB')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(file.name) || file.name.includes('..')) throw new OwnerFacingError('Use a safe image filename of at most 121 characters')
  const image = sharp(file.data, { failOn: 'error', limitInputPixels: 24_000_000 })
  // Decoder errors are library text, so they become one owner-facing message.
  const info = await image.metadata().catch(() => { throw new OwnerFacingError(invalidImage) })
  if (!info.format || !extensions[info.format] || !info.width || !info.height || info.width < 400 || info.height < 400 || info.width > 8000 || info.height > 8000) throw new OwnerFacingError(invalidImage)
  if (file.mimetype !== `image/${info.format}` || !extensions[info.format].includes(file.name.split('.').pop()?.toLowerCase() ?? '')) throw new OwnerFacingError('Image MIME type or extension does not match its content')
  // Parsing metadata does not decode every pixel; this rejects truncated scan data.
  await image.clone().raw().toBuffer().catch(() => { throw new OwnerFacingError(invalidImage) })
}

/**
 * The bytes stored for a validated upload. Encoding writes only the pixels and the
 * colour profile, so location, camera details and other metadata stay behind. Orientation
 * is applied to the pixels first, so the photo still reads the right way up.
 */
export async function sanitizeImage(data: Buffer): Promise<Buffer> {
  const { format } = await sharp(data, { failOn: 'error', limitInputPixels: 24_000_000 }).metadata()
  const encode = (quality: number) => {
    const image = sharp(data, { failOn: 'error', limitInputPixels: 24_000_000 }).autoOrient().keepIccProfile()
    if (format === 'png') return image.png({ compressionLevel: 9 }).toBuffer()
    if (format === 'webp') return image.webp({ quality }).toBuffer()
    return image.jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer()
  }
  const first = await encode(92)
  const stored = first.length > MAX_STORED_BYTES && format !== 'png' ? await encode(82) : first
  if (stored.length > MAX_STORED_BYTES) throw new OwnerFacingError('Image is empty, incomplete or exceeds 4 MB')
  return stored
}

/** A small variant for the Manager's owner-only preview, so opening the editor does not download every full file. */
export function photoThumbnail(data: Uint8Array): Promise<Buffer> {
  return sharp(data, { failOn: 'error', limitInputPixels: 24_000_000 }).resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
}
