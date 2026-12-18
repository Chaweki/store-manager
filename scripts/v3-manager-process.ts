// How the Store Manager is started on a V3 database and when it counts as ready. Shared by `npm run dev`
// (scripts/dev-v3.ts, the persistent development database) and the V3 browser lane (scripts/run-v3-e2e.ts, a disposable
// one), so that both start the same Manager with the same environment and the same readiness rule. DEVELOPMENT AND TEST
// ONLY: nothing here is a hosted or production procedure.
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const NEXT_BIN = 'node_modules/next/dist/bin/next'
/** The readiness probe's sign-in address: no account has it (the reserved .invalid domain). */
export const PROBE_EMAIL = 'readiness-probe@maison-ondaine.invalid'

/** The only names of this process's environment the Manager receives: what Node and Next need from the OS. */
const OPERATING_SYSTEM_NAMES = new Set([
  'ALLUSERSPROFILE', 'APPDATA', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'COMPUTERNAME', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH',
  'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'OS', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL', 'PROCESSOR_REVISION',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PUBLIC', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
  'HOME', 'LANG', 'LC_ALL', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ', 'USER', 'XDG_RUNTIME_DIR',
])

export function operatingSystemEnvironment(): Record<string, string | undefined> {
  const inherited: Record<string, string | undefined> = { NEXT_TELEMETRY_DISABLED: '1' }
  for (const [key, value] of Object.entries(process.env)) if (OPERATING_SYSTEM_NAMES.has(key.toUpperCase())) inherited[key] = value
  return inherited
}

/**
 * The Manager's whole environment on V3: `next dev` as the Manager identity, DJS_DATABASE_AUTHORITY=v3 and the
 * djs_v3_manager login only. No installer, superuser or storefront credential, and none of the V2 writer, issuer or
 * generation settings (the Manager's start-up refuses them under V3: src/cms/manager-startup.ts). NODE_ENV=development
 * is the value `next dev` sets itself (the V3 authority refuses a production build).
 */
/** `catalogue`: the catalogue's loopback origin, for the Manager's « View storefront » links (src/cms/catalogue-origin.ts). */
export function v3ManagerEnvironment(settings: { managerUri: string; secret: string; origins: string; media: string; catalogue?: string }): NodeJS.ProcessEnv {
  return {
    ...operatingSystemEnvironment(), NODE_ENV: 'development', DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_MODE: 'local', DJS_DATABASE_AUTHORITY: 'v3',
    DJS_DATABASE_URI: settings.managerUri, DJS_PAYLOAD_SECRET: settings.secret, DJS_TRUSTED_ORIGINS: settings.origins, DJS_CATALOG_SOURCE: 'cms', DJS_MEDIA_STORAGE: 'local',
    DJS_MEDIA_LOCAL_DIRECTORY: settings.media, ...(settings.catalogue && { DJS_CATALOGUE_ORIGIN: settings.catalogue }),
  }
}

/**
 * What the running Manager answers about its own database: a sign-in through the real route for an
 * address that has no account (the reserved .invalid domain, never the owner's), with a random password. 401 needs the
 * Manager's provider (djs_v3_manager, the identity policy, the V3 authority), the reviewed sign-in definer and the
 * password check; it writes nothing (no account matches, so no attempt is counted). A database the Manager cannot reach
 * answers 503 (or 500), never 401. Null when no answer came.
 */
export async function signInProbe(base: string, origin: string = base): Promise<number | null> {
  try {
    const response = await fetch(`${base}/manager/api/auth/login`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(120_000),
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: PROBE_EMAIL, password: randomBytes(18).toString('base64url') }),
    })
    return response.status
  } catch {
    return null
  }
}

export type V3Readiness = { readonly kind: 'ready' } | { readonly kind: 'refused'; readonly page: number; readonly probe: number | null } | { readonly kind: 'stopped' } | { readonly kind: 'timeout' }

/**
 * Waits until the Manager at `base` answers: ready only when the login page renders (200) AND the sign-in probe answers
 * 401 (a rendered page proves nothing about the database); any other first answer is a refusal.
 * `stopped` ends the wait early (the process exited or the caller is stopping).
 */
export async function waitForV3Manager(base: string, options: { limitMs: number; stopped: () => boolean; origin?: string }): Promise<V3Readiness> {
  for (let waited = 0; waited < options.limitMs; waited += 500) {
    if (options.stopped()) return { kind: 'stopped' }
    let page: number | null = null
    try { page = (await fetch(`${base}/manager/login`, { redirect: 'manual', signal: AbortSignal.timeout(5000) })).status } catch { /* not listening (or compiling) yet */ }
    if (page !== null) {
      // `origin` when the browser reaches the Manager through an HTTPS front (the trusted origin).
      const probe = await signInProbe(base, options.origin ?? base)
      return page === 200 && probe === 401 ? { kind: 'ready' } : { kind: 'refused', page, probe }
    }
    await delay(500)
  }
  return { kind: 'timeout' }
}
