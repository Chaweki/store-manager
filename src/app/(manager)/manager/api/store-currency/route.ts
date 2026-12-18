import { NextRequest } from 'next/server'
import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { changeStoreCurrency } from '@/cms/native-store-currency'
import { isTrustedOrigin } from '@/cms/origin'
import { isCurrencyCode } from '@/domain/currency'

// Native: src/cms/native-store-currency.ts (the reviewed definer where installed); Payload's update of the
// global is retired. The database guard still refuses a change while any price exists (409).
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request)) return jsonError('Invalid origin', 403)
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  let input: unknown
  try { input = await request.json() } catch { return jsonError('Invalid currency', 400) }
  const currency = input && typeof input === 'object' && 'currency' in input ? input.currency : undefined
  if (!isCurrencyCode(currency)) return jsonError('Invalid currency', 400)
  return changeStoreCurrency(session.db, session.user, currency)
}
