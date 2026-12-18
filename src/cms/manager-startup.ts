// The Manager's start-up check (src/instrumentation.ts `register`, before Next serves a request; when it throws, Next
// does not exit: every request then answers 500, see src/instrumentation.ts). The Manager runs only under the database
// authority (DJS_DATABASE_AUTHORITY=v3) in local mode (nativeWriteMode 'local': DJS_DATABASE_MODE=local, under `next dev`
// or under a production build started with the loopback-only DJS_LOCAL_PRODUCTION_WRITES=1, runtime-boundary.ts
// `localProductionWrites`). Everything else is refused here with a fixed reason, before any request: an unknown authority, another database mode, an invalid database or media storage
// configuration, or a missing, short or example session signing secret (session-token.ts `sessionSigningKey`).
import { CredentialRefusal, acquireCredentials, type CredentialOptions } from './credential-files'
import { releaseCredentials, runtimeSettings, type CredentialLease } from './credential-store'
import { databaseProfile } from './database-profile'
import { mediaStorage } from './media-storage'
import { assertManagerDatabaseReady } from './native-database'
import { databaseAuthority, nativeWriteMode } from './runtime-boundary'
import { sessionSigningKey } from '../server/auth/session-token'

type Environment = Record<string, string | undefined>

/** The reason the Manager may not start with this configuration, or null. Never names a credential's value. */
export function managerStartupProblem(env: Environment = runtimeSettings()): string | null {
  if (env.DJS_RUNTIME_IDENTITY !== 'manager') return null
  if (databaseAuthority(env) !== 'v3') return 'DJS_DATABASE_AUTHORITY must be v3'
  if (nativeWriteMode(env) === null) return 'The Manager runs in local mode only (DJS_DATABASE_MODE=local; a production build also needs the loopback-only DJS_LOCAL_PRODUCTION_WRITES=1)'
  try { databaseProfile(env) } catch (error) { return `Invalid database configuration: ${error instanceof Error ? error.message : 'unreadable'}` }
  if (env.DJS_MEDIA_STORAGE !== undefined) {
    try { mediaStorage(env) } catch (error) { return `Invalid media storage configuration: ${error instanceof Error ? error.message : 'unreadable'}` }
  }
  try { sessionSigningKey(env.DJS_PAYLOAD_SECRET ?? '') } catch { return 'DJS_PAYLOAD_SECRET must be a fresh secret with at least 32 characters' }
  return null
}

export function assertManagerStartup(env: Environment = runtimeSettings()): void {
  const problem = managerStartupProblem(env)
  if (problem) {
    console.error(`Manager start-up refused: ${problem}`)
    throw new Error('Manager start-up refused: invalid configuration')
  }
}

export type ManagerStartupOptions = { readonly credentials?: CredentialOptions }

/** Reads the credential files (credential-files.ts), then checks the configuration; releases the credentials on refusal. */
export function prepareManagerStartup(env: Environment = process.env, options: ManagerStartupOptions = {}): void {
  if (env.DJS_RUNTIME_IDENTITY !== 'manager' || env.NEXT_PHASE === 'phase-production-build') return
  let lease: CredentialLease | null
  try {
    lease = acquireCredentials('manager', env, options.credentials).lease
  } catch (error) {
    console.error(`Manager start-up refused: ${error instanceof CredentialRefusal ? error.message : 'the credential files could not be read'}`)
    throw new Error('Manager start-up refused: invalid configuration')
  }
  try {
    assertManagerStartup(runtimeSettings(env))
  } catch (error) {
    if (lease) releaseCredentials(lease)
    throw error
  }
}

/** The database's own readiness check (native-database.ts): reachable, the expected identity, the authority installed. */
export async function assertManagerDatabaseStartup(env: Environment = process.env): Promise<void> {
  if (env.DJS_RUNTIME_IDENTITY !== 'manager' || env.NEXT_PHASE === 'phase-production-build' || databaseAuthority(runtimeSettings(env)) !== 'v3') return
  try {
    await assertManagerDatabaseReady()
  } catch {
    console.error('Manager start-up refused: the V3 database is not ready (unavailable, credentials refused, identity policy failed, or no V3 authority)')
    throw new Error('Manager start-up refused: database not ready')
  }
}
