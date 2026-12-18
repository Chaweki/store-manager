import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { runtimeRouteRefusal } from '../cms/runtime-boundary'

it('wires creation only through the dedicated route', () => {
  const routes = globSync('src/app/(manager)/**/route.ts')
  const matches = routes.filter(route => /forwardDraftCreation/.test(readFileSync(route, 'utf8'))).map(route => route.replaceAll('\\', '/'))
  expect(matches).toEqual(['src/app/(manager)/manager/api/products/route.ts'])
})
it('allows only local or test Manager creation', () => {
  for (const mode of ['local', 'test']) expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', { DJS_DATABASE_MODE: mode })).toBeNull()
  for (const env of [{}, { DJS_DATABASE_MODE: 'hosted' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/products', env)).toBe(403)
  expect(runtimeRouteRefusal('storefront', 'POST', '/manager/api/products', { DJS_DATABASE_MODE: 'test' })).toBe(404)
})
// The retired native hosted mode (the native runtime profile) once admitted every native write the test database
// admits, and creation; every hosted profile, and Vercel, now refuses them.
it('refuses creation, the collection writes and the switched product writes in every hosted mode', () => {
  const hosted = { DJS_DATABASE_MODE: 'hosted', DJS_DATABASE_CONNECTION_ROLE: 'native-runtime' }
  const writes: [string, string][] = [['POST', '/manager/api/products'], ['POST', '/manager/api/collections'], ['PUT', '/manager/api/collections/7'], ['DELETE', '/manager/api/collections/7'],
    ...Object.values(SWITCHED).flatMap(([first, second, path]) => [first, second].filter(Boolean).map((method): [string, string] => [method, path]))]
  for (const [method, path] of writes) {
    for (const env of [hosted, { ...hosted, DJS_DATABASE_CONNECTION_ROLE: 'runtime' }, { ...hosted, DJS_DATABASE_CONNECTION_ROLE: undefined }, { ...hosted, VERCEL: '1' }]) {
      expect(runtimeRouteRefusal('manager', method, path, env), `${method} ${path} ${JSON.stringify(env)}`).toBe(method === 'PUT' && path === '/manager/api/products/7' ? null : 403)
    }
    expect(runtimeRouteRefusal('storefront', method, path, hosted)).toBe(404)
  }
  for (const [method, path] of [['POST', '/manager/api/collections/7'], ['PATCH', '/manager/api/collections/7'], ['POST', '/manager/api/local-proof'], ['DELETE', '/manager/api/photos/1']]) {
    expect(runtimeRouteRefusal('manager', method, path, hosted), `${method} ${path}`).toBe(403)
  }
})
it('allows the native collection writes only on a test database or in local development', () => {
  const test = { DJS_DATABASE_MODE: 'test' }
  for (const env of [test, { DJS_DATABASE_MODE: 'local' }]) {
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/collections', env)).toBeNull()
    for (const method of ['PUT', 'DELETE']) expect(runtimeRouteRefusal('manager', method, '/manager/api/collections/7', env)).toBeNull()
  }
  for (const env of [{}, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }, { DJS_DATABASE_MODE: 'local', VERCEL: '1' }, { DJS_DATABASE_MODE: 'hosted' }, { DJS_DATABASE_MODE: 'test', VERCEL: '1' }]) {
    expect(runtimeRouteRefusal('manager', 'POST', '/manager/api/collections', env)).toBe(403)
    expect(runtimeRouteRefusal('manager', 'PUT', '/manager/api/collections/7', env)).toBe(403)
    expect(runtimeRouteRefusal('manager', 'DELETE', '/manager/api/collections/7', env)).toBe(403)
  }
  for (const [method, path] of [['POST', '/manager/api/collections/7'], ['PUT', '/manager/api/collections'], ['DELETE', '/manager/api/collections'], ['PUT', '/manager/api/collections/0'], ['PUT', '/manager/api/collections/07'], ['DELETE', '/manager/api/collections/x'], ['PATCH', '/manager/api/collections/7']]) {
    expect(runtimeRouteRefusal('manager', method, path, test), `${method} ${path}`).toBe(403)
  }
  // Payload REST for collections: once refused (403), now retired in every identity (404).
  for (const [method, path] of [['POST', '/api/jewelry-collections'], ['PATCH', '/api/jewelry-collections/7'], ['DELETE', '/api/jewelry-collections/7']]) {
    expect(runtimeRouteRefusal('manager', method, path, test), `${method} ${path}`).toBe(404)
  }
  expect(runtimeRouteRefusal('storefront', 'POST', '/manager/api/collections', test)).toBe(404)
})

// The switched product writes: exactly these routes forward to the writer, and the boundary admits each
// of them in the Manager identity on a local or test database, and nothing else besides what it admitted before.
const SWITCHED: Record<string, [string, string, string]> = {
  'src/app/(manager)/manager/api/products/[id]/route.ts': ['PUT', 'DELETE', '/manager/api/products/7'],
  'src/app/(manager)/manager/api/products/[id]/publish/route.ts': ['POST', '', '/manager/api/products/7/publish'],
  'src/app/(manager)/manager/api/products/[id]/restore/route.ts': ['POST', '', '/manager/api/products/7/restore'],
  'src/app/(manager)/manager/api/collections/[id]/products/route.ts': ['POST', '', '/manager/api/collections/7/products'],
  // The calculated-price activation.
  'src/app/(manager)/manager/api/products/[id]/calculated-price-draft/activation/route.ts': ['POST', '', '/manager/api/products/7/calculated-price-draft/activation'],
}

it('forwards native product writes only from the switched routes', () => {
  const routes = globSync('src/app/**/route.ts')
  const matches = routes.filter(route => /forwardProductOperation/.test(readFileSync(route, 'utf8'))).map(route => route.replaceAll('\\', '/')).sort()
  expect(matches).toEqual(Object.keys(SWITCHED).sort())
})
it('admits each switched route in the Manager on a test database and in local development', () => {
  for (const [first, second, path] of Object.values(SWITCHED)) {
    for (const method of [first, second].filter(Boolean)) {
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'test' }), `${method} ${path}`).toBeNull()
      // Local development runs the writer's product operations; a production build in local mode does not (the draft
      // save, PUT, is admitted in every mode).
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'local' }), `${method} ${path} local`).toBeNull()
      expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'local', NODE_ENV: 'production' }), `${method} ${path} local production`).toBe(method === 'PUT' ? null : 403)
      expect(runtimeRouteRefusal('storefront', method, path, { DJS_DATABASE_MODE: 'test' })).toBe(404)
    }
  }
  // The draft save (PUT) is admitted in every mode; the others need the local writer.
  expect(runtimeRouteRefusal('manager', 'PUT', '/manager/api/products/7', {})).toBeNull()
  for (const [method, path] of [['DELETE', '/manager/api/products/7'], ['POST', '/manager/api/products/7/publish'], ['POST', '/manager/api/products/7/restore'], ['POST', '/manager/api/collections/7/products'], ['POST', '/manager/api/products/7/calculated-price-draft/activation']]) {
    expect(runtimeRouteRefusal('manager', method, path, { DJS_DATABASE_MODE: 'hosted' })).toBe(403)
  }
})
