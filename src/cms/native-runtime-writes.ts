import { runtimeSettings } from './credential-store'
import { nativeWriteMode } from './runtime-boundary'
import { assertDisposableTestDatabase } from './test-database'

// Where the native photo upload and store-currency change are
// active: never outside isolated testing or local development. As the
// Manager's native provider gates its own (src/cms/native-database.ts):
// - DJS_DATABASE_MODE=test, on the marked disposable database
//   (`assertDisposableTestDatabase`), in every runtime identity;
// - local development (nativeWriteMode). The writes then run on the native
//   provider, whose identity policy holds on every connection.
// Anywhere else both writes answer a fixed 503 and write nothing; Payload's
// create of jewelry-media and update of store-currency stay retired (no
// fallback).
//
// A confirmed database is remembered per process for its connection string (a
// globalThis slot: Next compiles each route into its own bundle); a failed
// check is not, so the next request checks again. Never throws; logs a static
// event only.

type Environment = Record<string, string | undefined>
type Slot = { confirmed?: string }

const SLOT = Symbol.for('maison-ondaine.native-runtime-writes')

/** The fixed 503 text (the Manager clients already recognize it). */
export const NATIVE_WRITES_UNAVAILABLE = 'The Manager is temporarily unavailable. Please try again.'

function slot(): Slot {
  const holder = globalThis as unknown as Record<symbol, Slot | undefined>
  holder[SLOT] ??= {}
  return holder[SLOT]
}

/** True in local development, or in test mode on the marked disposable database. */
export async function nativeRuntimeWritesActive(env: Environment = runtimeSettings()): Promise<boolean> {
  const mode = nativeWriteMode(env)
  if (!mode || !env.DJS_DATABASE_URI) return false
  // Local development (nativeWriteMode): no disposable marker; the provider's identity policy holds.
  if (mode === 'local') return true
  const state = slot()
  if (state.confirmed === env.DJS_DATABASE_URI) return true
  try {
    await assertDisposableTestDatabase()
  } catch {
    console.error('Manager native writes unavailable: no disposable test database')
    return false
  }
  state.confirmed = env.DJS_DATABASE_URI
  return true
}

/** Tests only: forgets the confirmed database. */
export function forgetNativeRuntimeWrites(): void {
  slot().confirmed = undefined
}
