import { NextRequest } from 'next/server'

import { parseCollectionUpdate } from '@/cms/collection-input'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { deleteCollectionWrite, updateCollectionWrite } from '@/cms/native-collection-writes'
import { isTrustedOrigin } from '@/cms/origin'

// The rename/publish and the delete run natively (src/cms/native-collection-writes.ts); Payload no longer writes
// collections.

type Context = { params: Promise<{ id: string }> }

async function authorized(request: NextRequest, { params }: Context) {
  if (!isTrustedOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 })
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return Response.json({ error: 'Sign in as the owner' }, { status: 401 })
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ error: 'Invalid collection' }, { status: 400 })
  return { session, id }
}

export async function PUT(request: NextRequest, context: Context) {
  const access = await authorized(request, context)
  if (access instanceof Response) return access
  const { session: { user }, id } = access
  const input = parseCollectionUpdate(await request.json().catch(() => null))
  if (typeof input === 'string') return jsonError(input, 400)
  return updateCollectionWrite(user, id, input)
}

export async function DELETE(request: NextRequest, context: Context) {
  const access = await authorized(request, context)
  if (access instanceof Response) return access
  const { session: { user }, id } = access
  return deleteCollectionWrite(user, id)
}
