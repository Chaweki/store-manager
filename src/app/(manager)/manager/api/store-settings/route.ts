import { NextRequest } from 'next/server'

import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { isTrustedOrigin } from '@/cms/origin'
import { changeStoreSettings, STORE_SETTINGS_ANSWERS } from '@/cms/native-store-settings'

// The owner's save of the store settings, `{ values, revision }`, through the reviewed definer only.
// Handler, validation, refusals and texts: src/cms/native-store-settings.ts. The same origin and owner-session checks as
// the store-currency route.
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError(STORE_SETTINGS_ANSWERS.signIn, 401)
  let input: unknown
  try { input = await request.json() } catch { return jsonError(STORE_SETTINGS_ANSWERS.invalid, 400) }
  return changeStoreSettings(session.db, session.user, input)
}
