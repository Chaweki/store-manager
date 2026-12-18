import { headers } from 'next/headers'

import { assertDisposableTestDatabase } from './test-database'

/** Test-only query rejection; both an explicit server flag and a marked test DB are required. */
export async function shouldFailProductListQuery(): Promise<boolean> {
  if (process.env.DJS_M02_TEST_QUERY_FAILURE !== '1' || process.env.DJS_DATABASE_MODE !== 'test') return false
  if ((await headers()).get('x-djs-m02-fail-product-query') !== '1') return false
  await assertDisposableTestDatabase()
  return true
}
