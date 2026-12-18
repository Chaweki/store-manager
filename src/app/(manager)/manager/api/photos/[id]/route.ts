import { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { isTrustedOrigin } from '@/cms/origin'

// Discards a photo uploaded but never attached. Removing a photo from a product
// is a product save, and keeps its file: older versions may still use it.
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError('Photo not found', 404)
  return jsonError('Photo deletion is unavailable', 409)
}
