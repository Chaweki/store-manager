import nextEnv from '@next/env'
import { pathToFileURL } from 'node:url'

// Match Next's production env-file loading before validating its environment.
export async function preflightStorefront() {
  nextEnv.loadEnvConfig(process.cwd(), false)
  // The pool module, not the catalogue reader: `npm start` runs this file under Node's own TypeScript loader, which
  // cannot resolve the reader's extensionless imports. storefront-pool.ts imports only `pg`.
  const { assertStorefrontReady, closeStorefrontPool, readLiveStoreFacts } = await import('../src/cms/storefront-pool.ts')
  // The deployment's store mode first (an unknown mode, or live with a demonstration-only setting, refuses before
  // any connection); in live mode, the public rows next (the fictional store's name, demonstration references or slugs).
  const { assertLiveData, assertStoreModeEnvironment } = await import('../src/cms/store-mode.ts')
  const mode = assertStoreModeEnvironment(process.env)
  try {
    await assertStorefrontReady()
    if (mode === 'live') assertLiveData(await readLiveStoreFacts())
  } finally {
    await closeStorefrontPool()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await preflightStorefront()
    console.log('Storefront preflight passed')
  } catch (error) {
    if (error instanceof Error && /^(?:Live store mode refused|Invalid DJS_STORE_MODE)/.test(error.message)) console.error(error.message)
    console.error('Storefront preflight failed')
    process.exitCode = 1
  }
}
