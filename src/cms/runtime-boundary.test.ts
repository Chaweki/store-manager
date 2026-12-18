import { describe, expect, it } from 'vitest'
import { localProductionWrites, nativeWriteMode, runtimeIdentity, runtimeRouteRefusal } from './runtime-boundary'

describe('runtime boundary', () => {
  it('preserves the existing mode only when no identity is set', () => {
    expect(runtimeIdentity({})).toBe('legacy')
    expect(runtimeIdentity({ DJS_RUNTIME_IDENTITY: 'storefront' })).toBe('storefront')
    expect(runtimeIdentity({ DJS_RUNTIME_IDENTITY: 'manager' })).toBe('manager')
    expect(() => runtimeIdentity({ DJS_RUNTIME_IDENTITY: 'invalid' })).toThrow()
    expect(() => runtimeIdentity({ VERCEL: '1' })).toThrow('A hosting platform (VERCEL) requires DJS_RUNTIME_IDENTITY')
    for (const mode of ['local', 'test']) expect(runtimeIdentity({ DJS_DATABASE_MODE: mode, DJS_RUNTIME_IDENTITY: 'manager' })).toBe('manager')
  })

  it('refuses every database mode but local and test at start-up, whatever the identity (the showcase runs locally only)', () => {
    for (const mode of ['hosted', 'production', '', 'LOCAL']) {
      for (const identity of [undefined, 'storefront', 'manager']) {
        expect(() => runtimeIdentity({ DJS_DATABASE_MODE: mode, DJS_RUNTIME_IDENTITY: identity }), `${mode} ${String(identity)}`).toThrow('DJS_DATABASE_MODE must be local or test (this showcase runs locally only)')
      }
    }
  })

  it('closes the storefront management surface and unsafe requests', () => {
    for (const path of ['/manager', '/manager/api/products', '/api/users/login', '/admin', '/api/graphql', '/fr/preview/store']) {
      expect(runtimeRouteRefusal('storefront', 'GET', path)).toBe(404)
      expect(runtimeRouteRefusal('storefront', 'POST', path)).toBe(404)
    }
    expect(runtimeRouteRefusal('storefront', 'POST', '/fr')).toBe(404)
    expect(runtimeRouteRefusal('storefront', 'PUT', '/manager/api/products/1')).toBe(404)
    expect(runtimeRouteRefusal('storefront', 'GET', '/fr')).toBeNull()
  })

  it('allows authentication and draft editing in the Manager', () => {
    for (const path of ['/manager/api/products', '/manager/api/local-proof', '/manager/api/products/1/publish', '/manager/api/auth/reauth']) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'hosted' })).toBe(403)
    }
    for (const mode of ['local', 'test']) expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', { DJS_DATABASE_MODE: mode })).toBeNull()
    // Creation follows nativeWriteMode, so a production build in local mode refuses it.
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' })).toBe(403)
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', { DJS_DATABASE_MODE: 'test', VERCEL: '1' })).toBe(403)
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/auth/login')).toBeNull()
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/auth/logout')).toBeNull()
    // Re-authentication serves the calculated-price dialogs: admitted on a test database only (see below).
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/auth/reauth')).toBe(403)
    expect(runtimeRouteRefusal('manager', 'GET', '/manager/api/auth/login')).toBeNull()
    expect(runtimeRouteRefusal('manager', 'PUT', '/manager/api/products/1')).toBeNull()
    for (const path of ['/manager/api/products', '/manager/api/products/0', '/manager/api/products/01', '/manager/api/products/1/publish', '/manager/api/products/1/restore', '/manager/api/collections/1', '/manager/api/auth/login']) {
      expect(runtimeRouteRefusal('manager', 'PUT', path)).toBe(403)
    }
    expect(runtimeRouteRefusal('manager', 'DELETE', '/manager/api/products/1', {})).toBe(403)
    expect(runtimeRouteRefusal('manager', 'GET', '/manager')).toBeNull()
    expect(runtimeRouteRefusal('legacy', 'POST', '/manager/api/products')).toBeNull()
  })

  it('admits the photo upload, the store-currency change and the store-settings save in the Manager on a test database or in local development only', () => {
    for (const path of ['/manager/api/photos', '/manager/api/store-currency', '/manager/api/store-settings']) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'test' }), path).toBeNull()
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'local' }), `local ${path}`).toBeNull()
      for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) {
        expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBe(403)
      }
      for (const method of ['PUT', 'PATCH', 'DELETE']) expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'test' }), `${method} ${path}`).toBe(403)
      expect(runtimeRouteRefusal('storefront', 'POST', path, { DJS_DATABASE_MODE: 'test' })).toBe(404)
      expect(runtimeRouteRefusal('legacy', 'POST', path, {})).toBeNull()
    }
    for (const path of ['/manager/api/homepage', '/manager/api/homepage/publish', '/manager/api/homepage/discard', '/manager/api/homepage/restore', '/manager/api/photos/1', '/manager/api/photos/', '/manager/api/store-currency/1', '/manager/api/store-settings/1', '/manager/api/store-settings/', '/manager/api/media', '/manager/api/homepage/', '/manager/api/homepage/publish/', '/manager/api/homepage/save', '/manager/api/homepage/versions/1', '/manager/api/homepage/restore/1']) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'test' }), path).toBe(403)
    }
    expect(runtimeRouteRefusal('manager', 'DELETE', '/manager/api/photos/1', { DJS_DATABASE_MODE: 'test' })).toBe(403)
  })

  it('admits re-authentication and the native calculated-price writes in the Manager on a test database or in local development only', () => {
    const writes = ['/manager/api/auth/reauth', '/manager/api/gold-quotes', '/manager/api/products/7/calculated-price-draft', '/manager/api/products/7/calculated-price-draft/overlap-review', '/manager/api/products/7/calculated-price-draft/basis-acknowledgement', '/manager/api/products/7/calculated-price-draft/approval', '/manager/api/products/7/calculated-price-draft/activation',
      '/manager/api/pricing/rate-sources', '/manager/api/pricing/rate-sources/deactivation', '/manager/api/pricing/rates', '/manager/api/pricing/store-rules']
    for (const path of writes) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'test' }), path).toBeNull()
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'local' }), `local ${path}`).toBeNull()
      for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBe(403)
      expect(runtimeRouteRefusal('manager', 'PUT', path, { DJS_DATABASE_MODE: 'test' }), `PUT ${path}`).toBe(403)
      expect(runtimeRouteRefusal('storefront', 'POST', path, { DJS_DATABASE_MODE: 'test' })).toBe(404)
    }
    for (const path of ['/manager/api/auth/reauthx', '/manager/api/gold-quotes/1', '/manager/api/products/0/calculated-price-draft', '/manager/api/products/7/calculated-price-draft/other', '/manager/api/products/7/calculated-price-draft/approval/x',
      '/manager/api/pricing', '/manager/api/pricing/rate-sources/1', '/manager/api/pricing/rate-sources/deactivation/x', '/manager/api/pricing/rates/x', '/manager/api/pricing/store-rule', '/manager/api/pricing/other']) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'test' }), path).toBe(403)
    }
  })

  it('admits the owner-account writes where native writes run, and nothing next to them', () => {
    const hosted = { DJS_DATABASE_MODE: 'hosted', DJS_DATABASE_CONNECTION_ROLE: 'native-runtime' }
    for (const path of ['/manager/api/auth/password', '/manager/api/auth/sign-out-others']) {
      for (const env of [{ DJS_DATABASE_MODE: 'test' }, { DJS_DATABASE_MODE: 'local' }]) expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBeNull()
      for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, hosted, { ...hosted, VERCEL: '1' }]) {
        expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBe(403)
      }
      expect(runtimeRouteRefusal('manager', 'PUT', path, { DJS_DATABASE_MODE: 'test' })).toBe(403)
      expect(runtimeRouteRefusal('manager', 'DELETE', path, { DJS_DATABASE_MODE: 'test' })).toBe(403)
      expect(runtimeRouteRefusal('storefront', 'POST', path, { DJS_DATABASE_MODE: 'test' })).toBe(404)
    }
    for (const path of ['/manager/api/auth/password/x', '/manager/api/auth/sign-out-everywhere', '/manager/api/auth/unlock', '/manager/api/auth/users']) {
      expect(runtimeRouteRefusal('manager', 'POST', path, { DJS_DATABASE_MODE: 'test' }), path).toBe(403)
    }
  })

  it('admits the runtime-definer and pricing writes in local development and test mode only, never in a hosted mode', () => {
    const hosted = { DJS_DATABASE_MODE: 'hosted', DJS_DATABASE_CONNECTION_ROLE: 'native-runtime' }
    const writes = ['/manager/api/photos', '/manager/api/store-currency', '/manager/api/store-settings', '/manager/api/auth/reauth', '/manager/api/gold-quotes', '/manager/api/products/7/calculated-price-draft',
      '/manager/api/products/7/calculated-price-draft/approval', '/manager/api/products/7/calculated-price-draft/activation',
      '/manager/api/pricing/rate-sources', '/manager/api/pricing/rate-sources/deactivation', '/manager/api/pricing/rates', '/manager/api/pricing/store-rules']
    for (const path of writes) {
      for (const env of [{ DJS_DATABASE_MODE: 'test' }, { DJS_DATABASE_MODE: 'local' }]) expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBeNull()
      for (const env of [hosted, { ...hosted, DJS_DATABASE_CONNECTION_ROLE: 'runtime' }, { ...hosted, DJS_DATABASE_CONNECTION_ROLE: 'migration' }, { ...hosted, VERCEL: '1' }, { DJS_DATABASE_CONNECTION_ROLE: 'native-runtime' }]) {
        expect(runtimeRouteRefusal('manager', 'POST', path, env), `${path} ${JSON.stringify(env)}`).toBe(403)
      }
      expect(runtimeRouteRefusal('storefront', 'POST', path, hosted)).toBe(404)
    }
    expect(nativeWriteMode(hosted)).toBeNull()
    expect(nativeWriteMode({ DJS_DATABASE_MODE: 'test' })).toBe('test')
    // Local development, never in a production build or on a hosting platform.
    for (const env of [{ DJS_DATABASE_MODE: 'local' }, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'development' }]) expect(nativeWriteMode(env), JSON.stringify(env)).toBe('local')
    for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, { ...hosted, VERCEL: '1' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) expect(nativeWriteMode(env), JSON.stringify(env)).toBeNull()
  })

  it('lets a local production build write only through the explicit loopback opt-in, on the V3 authority', () => {
    const v3 = { DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }
    const loopback = 'http://127.0.0.1:3430,http://localhost:3430'
    expect(nativeWriteMode(v3)).toBeNull()
    expect(nativeWriteMode({ ...v3, DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: loopback })).toBe('local')
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', { ...v3, DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: loopback })).toBeNull()
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', v3)).toBe(403)
    for (const [extra, why] of [
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1' }, 'no trusted origins'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: '' }, 'empty trusted origins'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: 'true', DJS_TRUSTED_ORIGINS: loopback }, 'not exactly 1'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'http://127.0.0.1:3430,https://store.example' }, 'one non-loopback origin'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'https://127.0.0.1:3430' }, 'HTTPS is not the local loopback form'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'http://127.0.0.1' }, 'no explicit port'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'http://127.0.0.1:99999' }, 'port out of range'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'http://127.0.0.2:3430' }, 'another loopback address'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: 'http://localhost.example:3430' }, 'a look-alike host'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: loopback, VERCEL: '1' }, 'a hosting platform'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: loopback, DJS_DATABASE_MODE: 'test' }, 'test mode with V3'],
      [{ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: loopback, DJS_DATABASE_AUTHORITY: undefined }, 'the V2 authority'],
    ] as const) expect(nativeWriteMode({ ...v3, ...extra }), why).toBeNull()
    expect(localProductionWrites({ DJS_LOCAL_PRODUCTION_WRITES: '1', DJS_TRUSTED_ORIGINS: ' http://localhost:3430 , http://127.0.0.1:3430 ' })).toBe(true)
  })

  it('retires the Payload admin, REST and GraphQL in every identity', () => {
    for (const identity of ['legacy', 'manager', 'storefront'] as const) {
      for (const method of ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE']) {
        for (const path of ['/admin', '/admin/collections/users', '/api', '/api/users/login', '/api/users/logout', '/api/users/refresh-token', '/api/users/me', '/api/users/1', '/api/graphql', '/api/jewelry-products']) {
          expect(runtimeRouteRefusal(identity, method, path, { DJS_DATABASE_MODE: 'test' }), `${identity} ${method} ${path}`).toBe(404)
        }
      }
    }
    for (const path of ['/manager/api/auth/login', '/manager/api/auth/logout', '/manager/api/auth/reauth']) expect(runtimeRouteRefusal('legacy', 'POST', path)).toBeNull()
    expect(runtimeRouteRefusal('legacy', 'GET', '/administration')).toBeNull()
  })

  it('admits the native product writes only on a test database or in local development', () => {
    // The calculated-price activation is one of them.
    const writes: [string, string][] = [['DELETE', '/manager/api/products/1'], ['POST', '/manager/api/products/1/publish'], ['POST', '/manager/api/products/12/restore'], ['POST', '/manager/api/collections/3/products'],
      ['POST', '/manager/api/products/12/calculated-price-draft/activation']]
    for (const [method, path] of writes) {
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'test' })).toBeNull()
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'local' }), `local ${method} ${path}`).toBeNull()
      for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) expect(runtimeRouteRefusal('manager', method, path, env)).toBe(403)
      expect(runtimeRouteRefusal('storefront', method, path, { DJS_DATABASE_MODE: 'test' })).toBe(404)
    }
    const test = { DJS_DATABASE_MODE: 'test' }
    // Everything else stays refused: other methods, malformed ids, other paths. (The approval POST is admitted with the
    // other calculated-price writes, test above.) (POST /manager/api/photos and POST /manager/api/store-currency are
    // admitted on a test database: their own test above; the photo discard stays refused.)
    for (const [method, path] of [['PUT', '/manager/api/products/1/publish'], ['DELETE', '/manager/api/products/0'], ['DELETE', '/manager/api/products/01'], ['POST', '/manager/api/products/1/publish/x'],
      ['POST', '/manager/api/products/1/unpublish'], ['DELETE', '/manager/api/collections/3/products'], ['POST', '/manager/api/collections/3'],
      ['POST', '/manager/api/local-proof'], ['DELETE', '/manager/api/photos/1'],
      ['PUT', '/manager/api/products/12/calculated-price-draft/activation'], ['POST', '/manager/api/products/0/calculated-price-draft/activation'], ['PUT', '/manager/api/products/12/calculated-price-draft/approval']]) {
      expect(runtimeRouteRefusal('manager', method, path, test), `${method} ${path}`).toBe(403)
    }
    // Payload REST and /admin: once refused (403), now retired in every identity (404).
    for (const [method, path] of [['PATCH', '/api/jewelry-products/1'], ['DELETE', '/api/jewelry-products/1'], ['POST', '/api/jewelry-products'], ['POST', '/api/jewelry-products/versions/1'], ['POST', '/admin/collections/jewelry-products/1']]) {
      expect(runtimeRouteRefusal('manager', method, path, test), `${method} ${path}`).toBe(404)
    }
    // The collection create, rename and delete are admitted on a test database (src/writer/route-boundary.test.ts) and
    // in local development, never in a production build.
    for (const [method, path] of [['PUT', '/manager/api/collections/3'], ['POST', '/manager/api/collections'], ['DELETE', '/manager/api/collections/3']]) {
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'local' }), `${method} ${path}`).toBeNull()
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }), `${method} ${path}`).toBe(403)
      expect(runtimeRouteRefusal('manager', method, path, test), `${method} ${path}`).toBeNull()
    }
  })
})
