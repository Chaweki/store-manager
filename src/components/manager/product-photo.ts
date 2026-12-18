// Checks a chosen photo before it is sent, with the limits of
// src/cms/image-validation.ts, so a refusal reads in French on the photo step.
// The server still validates every upload.

const acceptedTypes: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const acceptedExtensions: Record<string, readonly string[]> = { 'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'], 'image/webp': ['webp'] }
const maxBytes = 4_000_000
const minSide = 400
const maxSide = 8000
const maxPixels = 24_000_000

export const photoAccept = Object.keys(acceptedTypes).join(',')
export const photoConstraints = 'JPEG, PNG ou WebP · 4 Mo max · 400 à 8 000 px de côté'

export type PhotoSelection =
  | { status: 'none' }
  | { status: 'checking'; name: string }
  | { status: 'ready'; name: string; file: File; url: string }
  | { status: 'refused'; name: string; message: string }

function megabytes(bytes: number): string {
  // Rounded up, so a file just over the limit never reads as "4,0 Mo".
  return (Math.ceil(bytes / 100_000) / 10).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

export function photoFileError(file: { name: string; type: string; size: number }): string | undefined {
  if (!acceptedTypes[file.type]) {
    const extension = file.name.includes('.') ? file.name.split('.').pop()?.toUpperCase() : undefined
    return `Format refusé${extension ? ` (${extension})` : ''}. Utilisez JPEG, PNG ou WebP.`
  }
  if (file.size === 0) return 'Ce fichier est vide.'
  if (file.size > maxBytes) return `Fichier trop lourd : ${megabytes(file.size)} Mo. Maximum 4 Mo.`
  return undefined
}

export function photoSizeError(width: number, height: number): string | undefined {
  if (width < minSide || height < minSide) return `Image trop petite : ${width} × ${height} px. Minimum 400 px de côté.`
  if (width > maxSide || height > maxSide) return `Image trop grande : ${width} × ${height} px. Maximum 8 000 px de côté.`
  if (width * height > maxPixels) return `Image trop grande : ${width} × ${height} px. Maximum 24 millions de pixels.`
  return undefined
}

/**
 * The server accepts only plain file names, so "Bague étoile.jpg" is sent as
 * "Bague-etoile.jpg". The extension follows the file's type when the name has
 * none the server would accept for it.
 */
export function safeUploadName(name: string, type: string): string {
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  const base = (dot > 0 ? name.slice(0, dot) : name)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 100)
  const accepted = acceptedExtensions[type]
  return `${base || 'photo'}.${accepted?.includes(extension) ? extension : acceptedTypes[type] ?? extension}`
}

/** Decodes the file in the browser to read its size; an undecodable file is refused. */
export async function photoDecodeError(file: File): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(file)
    const { width, height } = bitmap
    bitmap.close()
    return photoSizeError(width, height)
  } catch {
    return 'Cette image est illisible ou endommagée. Choisissez un autre fichier.'
  }
}
