// How the existing storefront is started on a V3 database and when it counts as ready. Shared by
// `npm run dev:catalogue` (scripts/dev-v3.ts --storefront, the persistent development database) and the V3 browser lane's
// integrated storefront mode (scripts/run-v3-e2e.ts --lane-storefront, a disposable one), so that both start the same
// storefront with the same environment and the same readiness rule. DEVELOPMENT AND TEST ONLY: nothing here is a hosted
// or production procedure.
//
// Production-build mode runs the package's own scripts through npm, unchanged: `npm run build`
// (`next build --webpack` into .next-storefront) and `npm start` (scripts/start.mjs: the start-up preflight, then
// `next start`). Development mode runs `next dev --webpack`.
import { connect } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

import { V3_STOREFRONT_LOGIN } from '../src/cms/storefront-pool'
import { NEXT_BIN, operatingSystemEnvironment } from './v3-manager-process'

/** The files Next would load into the storefront from the checkout, in either mode: refused before anything starts. */
export const STOREFRONT_ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local', '.env.production', '.env.production.local']

/**
 * The storefront's whole environment on V3: the storefront identity, DJS_DATABASE_AUTHORITY=v3, local mode and the
 * djs_v3_storefront login only, the database catalogue opened to visitors, the photos read from `media` (the Manager's
 * folder). No Manager secret, owner password, installer, superuser, writer or issuer setting: the storefront refuses them
 * (src/cms/storefront-pool.ts). NODE_ENV is the value `next dev` or `next build`/`next start` set themselves.
 */
export function v3StorefrontEnvironment(settings: { storefrontUri: string; media: string; production: boolean }): NodeJS.ProcessEnv {
  return {
    ...operatingSystemEnvironment(), NODE_ENV: settings.production ? 'production' : 'development', DJS_RUNTIME_IDENTITY: 'storefront', DJS_DATABASE_AUTHORITY: 'v3',
    DJS_DATABASE_MODE: 'local', DJS_DATABASE_URI: settings.storefrontUri, DJS_STOREFRONT_DATABASE_USER: V3_STOREFRONT_LOGIN, DJS_CATALOG_SOURCE: 'cms',
    DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_MEDIA_STORAGE: 'local', DJS_MEDIA_LOCAL_DIRECTORY: settings.media,
  }
}

/** npm's own CLI script, from the npm that runs this tool (`npm run …` sets npm_execpath); null outside npm. */
export function npmCli(env: NodeJS.ProcessEnv = process.env): string | null {
  const cli = env.npm_execpath
  return cli && /npm-cli\.js$/.test(cli) ? cli : null
}

/** The arguments of `node <npm-cli> …` for one of the storefront's package scripts. */
export function storefrontCommand(cli: string, mode: 'build' | 'start' | 'dev', port: number): string[] {
  if (mode === 'build') return [cli, 'run', 'build']
  // scripts/start.mjs passes its own arguments to `next start` after its default `-p 3421`; the last -p wins.
  if (mode === 'start') return [cli, 'start', '--', '-p', String(port)]
  return [NEXT_BIN, 'dev', '--webpack', '-H', '127.0.0.1', '-p', String(port)]
}

/** The storefront login's sessions on one database (pg_stat_activity, visible to any login without query texts). */
export const STOREFRONT_CONNECTIONS_SQL = `SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity WHERE usename = '${V3_STOREFRONT_LOGIN}' AND datname = $1`

export type V3StorefrontReadiness = { readonly kind: 'ready' } | { readonly kind: 'refused'; readonly fr: number | null; readonly ar: number | null } | { readonly kind: 'stopped' } | { readonly kind: 'timeout' }

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (open: boolean) => { socket.destroy(); resolve(open) }
    socket.setTimeout(2000, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

async function status(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(300_000) })
    await response.arrayBuffer().catch(() => undefined)
    return response.status
  } catch { return null }
}

/**
 * Waits until the storefront at `base` serves: ready only when both public homes, /fr and /ar, answer 200. With the
 * catalogue open, each home reads the whole public catalogue through the storefront's pool first (its metadata awaits it),
 * and a failed read answers 500 (no public error boundary): so 200 needs a connection as djs_v3_storefront that passed the
 * read-only and V3 authority checks. Any other first answer is a refusal. `stopped` ends the wait early.
 */
export async function waitForV3Storefront(base: string, options: { limitMs: number; stopped: () => boolean }): Promise<V3StorefrontReadiness> {
  const port = Number(new URL(base).port)
  for (let waited = 0; waited < options.limitMs; waited += 500) {
    if (options.stopped()) return { kind: 'stopped' }
    if (await listening(port)) {
      const fr = await status(`${base}/fr`)
      const ar = fr === 200 ? await status(`${base}/ar`) : null
      return fr === 200 && ar === 200 ? { kind: 'ready' } : { kind: 'refused', fr, ar }
    }
    await delay(500)
  }
  return { kind: 'timeout' }
}
