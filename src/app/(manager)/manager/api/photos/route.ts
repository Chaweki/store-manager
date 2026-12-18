import { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError, multipartForm } from '@/cms/manager-route'
import { createUploadedPhoto, photoUploadFailure } from '@/cms/native-photo-upload'
import { isTrustedOrigin } from '@/cms/origin'

// One file per request, because a hosted function refuses a body above 4.5 MB.
// The photo is stored privately and attached to nothing: saving the product attaches it.
// Native: validated, sanitized, stored and recorded by src/cms/native-photo-upload.ts
// (the reviewed definer where installed); Payload's create of jewelry-media is retired.
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const form = await multipartForm(request)
  if (!form) return jsonError('Send the photo as multipart form data', 400)
  const photo = form.get('photo')
  if (!(photo instanceof File) || photo.size === 0 || photo.size > 4_000_000 || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) return jsonError('Choose a JPEG, PNG or WebP photo under 4 MB', 400)
  const { db, user } = session
  try {
    const bytes = Buffer.from(await photo.arrayBuffer())
    const media = await createUploadedPhoto(db, user, { data: bytes, name: photo.name, mimetype: photo.type, size: bytes.length })
    return Response.json({ id: media.id, name: media.filename, width: media.width, height: media.height }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    // A failure after the file was stored can leave an unreferenced file; the orphan report lists it (native-photo-upload.ts).
    return photoUploadFailure(error)
  }
}
