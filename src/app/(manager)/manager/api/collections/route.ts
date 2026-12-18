import { NextRequest } from 'next/server'

import { parseCollectionCreate } from '@/cms/collection-input'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { createCollectionWrite } from '@/cms/native-collection-writes'
import { isTrustedOrigin } from '@/cms/origin'

// The create runs natively (src/cms/native-collection-writes.ts); Payload no longer writes collections.
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request)) return Response.json({ error: 'Invalid origin' }, { status: 403 })
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return Response.json({ error: 'Sign in as the owner' }, { status: 401 })
  const input = parseCollectionCreate(await request.json().catch(() => null))
  if (typeof input === 'string') return jsonError(input, 400)
  return createCollectionWrite(session.user, input)
}
