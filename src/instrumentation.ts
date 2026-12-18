import { runtimeIdentity } from './cms/runtime-boundary'

export async function register() {
  // Every identity checks the deployment's store mode first: an unknown DJS_STORE_MODE, or `live` with a
  // demonstration-only setting or outside the storefront, refuses (src/cms/store-mode.ts). Demonstration is unchanged.
  const mode = process.env.NEXT_RUNTIME === 'nodejs' ? (await import('./cms/store-mode')).assertStoreModeEnvironment() : 'demonstration'
  if (process.env.NEXT_RUNTIME === 'nodejs' && runtimeIdentity() === 'storefront') {
    // A configured media storage must be valid before the storefront serves (its own storage identity only, never the
    // Manager's: src/cms/media-storage.ts). Here, not in storefront-pool.ts, which Node loads without a bundler.
    if (process.env.DJS_MEDIA_STORAGE !== undefined) (await import('./cms/media-storage')).mediaStorage()
    const { assertStorefrontReady, readLiveStoreFacts } = await import('./cms/storefront-reader')
    await assertStorefrontReady()
    // In live mode, the public rows must hold no fictional data (the fictional store's name, a demonstration
    // reference or slug); every public catalogue read checks them again (src/cms/catalog.ts).
    if (mode === 'live') (await import('./cms/store-mode')).assertLiveData(await readLiveStoreFacts())
  }
  // The Manager refuses to start on a configuration that breaks a start-up rule (src/cms/manager-startup.ts). Observed
  // with Next 16.4.5: `next start` does not exit when this hook throws; it stays up and answers every request with 500
  // (the hook's failure is raised again), so it serves nothing either way. Its credentials come from their files
  // first, and the external generation file must pass its custody rules (src/cms/manager-startup.ts).
  if (process.env.NEXT_RUNTIME === 'nodejs' && runtimeIdentity() === 'manager') {
    const { assertManagerDatabaseStartup, prepareManagerStartup } = await import('./cms/manager-startup')
    prepareManagerStartup()
    // A Manager on the local database profile (database/v3) reaches its database (djs_v3_manager, the identity policy,
    // the V3 authority) before it serves; a no-op under any other database authority.
    await assertManagerDatabaseStartup()
  }
}
