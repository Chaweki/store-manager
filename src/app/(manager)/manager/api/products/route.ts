import { NextRequest } from 'next/server'
import { databaseProfile } from '@/cms/database-profile'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { isTrustedOrigin } from '@/cms/origin'
import { nativeWriteMode } from '@/cms/runtime-boundary'
import { forwardDraftCreation, lookupDraftReceipt } from '@/writer/manager-create'

/** The Manager identity where creation reaches the writer: local or test mode (nativeWriteMode). */
function localManager(): boolean {
  if (process.env.DJS_RUNTIME_IDENTITY !== 'manager') return false
  if (nativeWriteMode() === null) return false
  try { databaseProfile(); return true } catch { return false }
}

export async function POST(request: NextRequest) {
  if (!localManager()) return jsonError('Unavailable', 403)
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  return forwardDraftCreation(request, String(session.user.id), { db: session.db, ownerId: session.user.id, sessionId: session.user._sid })
}

// Absence is not proof that an in-flight operation will not commit.
export async function GET(request: NextRequest) {
  if (!localManager()) return jsonError('Unavailable', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const params = request.nextUrl.searchParams
  const operationId = params.get('operationId') ?? ''
  if ([...params.keys()].length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId)) return jsonError('Invalid request', 400)
  return lookupDraftReceipt(request, String(session.user.id), operationId)
}
