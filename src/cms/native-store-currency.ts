import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { setStoreCurrencyNative, STORE_CURRENCY_WRITE_REASONS } from '../server/modules/store/currency-write'
import { NativeOperationError } from '../server/security/native-error'
import type { ManagerDatabase } from './manager-database'
import type { OwnerUser } from './native-auth'
import { NATIVE_WRITES_UNAVAILABLE, nativeRuntimeWritesActive } from './native-runtime-writes'
import { managerGeneration } from './runtime-generation'

// The Manager's store-currency change, native: POST
// /manager/api/store-currency calls `changeStoreCurrency`, which runs
// src/server/modules/store/currency-write.ts on the Manager's native database
// (the Manager's role), through the reviewed definer djs_store_currency_set where it is
// installed. Payload's update of the global is retired in the same change
// (StoreCurrency.ts `update: () => false`).
//
// Active only in test mode, outside Vercel, on the marked disposable database
// (native-runtime-writes.ts); anywhere else a fixed 503, nothing written.
//
// Answers are today's texts and statuses: the database's refusal while a price
// exists (the database price guard's 23514) is 409 'Currency change refused'; a
// session the database no longer accepts is 401 'Sign in as the owner';
// anything else (a lock wait past the 5 s cap included, as before) is 500
// 'Unable to change currency', logged as a static event name.

const refused = 'Currency change refused'
const failed = 'Unable to change currency'
const signIn = 'Sign in as the owner'

function json(body: object, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/** The route's answer for a currency the request already validated. */
export async function changeStoreCurrency(db: ManagerDatabase, user: OwnerUser, currency: unknown): Promise<Response> {
  if (!await nativeRuntimeWritesActive()) return json({ error: NATIVE_WRITES_UNAVAILABLE }, 503)
  const principal = ownerPrincipalFrom(user)
  if (!principal) return json({ error: signIn }, 401)
  try {
    const saved = await setStoreCurrencyNative(db, principal, currency, { sessionId: user._sid, generation: await managerGeneration() })
    return json({ currency: saved.currency }, 200)
  } catch (error) {
    if (error instanceof NativeOperationError) {
      if (error.category === 'conflict' && error.reason === STORE_CURRENCY_WRITE_REASONS['currency-locked']) return json({ error: refused }, 409)
      if (error.category === 'forbidden') return json({ error: signIn }, 401)
      if (error.category === 'invalid') return json({ error: 'Invalid currency' }, 400)
    }
    console.error('Manager currency change failed')
    return json({ error: failed }, 500)
  }
}
