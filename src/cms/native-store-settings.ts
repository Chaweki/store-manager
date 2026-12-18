import { STORE_SETTINGS_FIELDS, validateStoreSettingsInput, type StoreSettingsField, type StoreSettingsProblem } from '../domain/store-settings'
import { ownerPrincipalFrom } from '../server/auth/owner-principal'
import { setStoreSettingsNative, STORE_SETTINGS_WRITE_REASONS } from '../server/modules/store/settings-write'
import { NativeOperationError } from '../server/security/native-error'
import type { ManagerDatabase } from './manager-database'
import type { OwnerUser } from './native-auth'
import { NATIVE_WRITES_UNAVAILABLE, nativeRuntimeWritesActive } from './native-runtime-writes'
import { managerGeneration } from './runtime-generation'

// The Manager's store-settings save: POST /manager/api/store-settings calls
// `changeStoreSettings`, which runs src/server/modules/store/settings-write.ts on the Manager's native database, through
// the reviewed definer djs_store_settings_set (096) only. The pattern of the store-currency route
// (src/cms/native-store-currency.ts).
//
// The body is `{ values: { nameFr, nameAr, whatsapp, enquiryEmail, appointmentUrl }, revision }`: the owner's entries
// and the revision the page read. The entries are validated and normalized here (src/domain/store-settings.ts) before
// anything else, so a refusal names each field; the save module checks the stored form again, and the table's
// constraints after it.
//
// Answers (JSON, never cached; no value of the request or of the database is echoed in an error):
// - 200 `{ settings }`: the saved values, normalized, with the new revision;
// - 400 'Invalid store settings', with `problems` (field → code) when the entries were refused;
// - 401 'Sign in as the owner': no owner principal, no session id, or a session the database no longer accepts;
// - 409 'Store settings changed': another save came first (the revision differs); nothing was written;
// - 503 the fixed unavailable text: native writes inactive here, the definer not installed (an installation without
//   096), a closed restore fence, or a lock wait past the 5 s cap; nothing was written;
// - 500 'Unable to save store settings', logged as a static event name.

export const STORE_SETTINGS_ANSWERS = Object.freeze({
  invalid: 'Invalid store settings',
  stale: 'Store settings changed',
  signIn: 'Sign in as the owner',
  failed: 'Unable to save store settings',
})

const A = STORE_SETTINGS_ANSWERS
const R = STORE_SETTINGS_WRITE_REASONS

function json(body: object, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647

/** The body's entries and revision, or the 400 answer (with the problem of each refused field). */
function parsed(input: unknown): { values: unknown; revision: number } | Response {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return json({ error: A.invalid }, 400)
  const { values, revision } = input as { values?: unknown; revision?: unknown }
  if (typeof values !== 'object' || values === null || Array.isArray(values) || !isRevision(revision)) return json({ error: A.invalid }, 400)
  // Only the five fields: an unknown key is refused rather than ignored.
  if (Object.keys(values).some((key) => !(STORE_SETTINGS_FIELDS as readonly string[]).includes(key))) return json({ error: A.invalid }, 400)
  return { values, revision }
}

/** The route's answer for a request whose owner session the route already checked. */
export async function changeStoreSettings(db: ManagerDatabase, user: OwnerUser, input: unknown): Promise<Response> {
  const body = parsed(input)
  if (body instanceof Response) return body
  const checked = validateStoreSettingsInput(body.values)
  if (!checked.ok) return json({ error: A.invalid, problems: checked.problems satisfies Partial<Record<StoreSettingsField, StoreSettingsProblem>> }, 400)
  if (!await nativeRuntimeWritesActive()) return json({ error: NATIVE_WRITES_UNAVAILABLE }, 503)
  const principal = ownerPrincipalFrom(user)
  if (!principal) return json({ error: A.signIn }, 401)
  try {
    const settings = await setStoreSettingsNative(db, principal, checked.values, body.revision, { sessionId: user._sid, generation: await managerGeneration() })
    return json({ settings }, 200)
  } catch (error) {
    if (error instanceof NativeOperationError) {
      if (error.category === 'conflict' && error.reason === R['settings-stale']) return json({ error: A.stale }, 409)
      if (error.category === 'conflict' && error.reason === R['settings-busy']) return json({ error: NATIVE_WRITES_UNAVAILABLE }, 503)
      if (error.category === 'forbidden') return json({ error: A.signIn }, 401)
      if (error.category === 'invalid') return json({ error: A.invalid }, 400)
      if (error.category === 'unavailable' && (error.reason === R['settings-definer-missing'] || error.reason === null)) return json({ error: NATIVE_WRITES_UNAVAILABLE }, 503)
    }
    console.error('Manager store settings save failed')
    return json({ error: A.failed }, 500)
  }
}
