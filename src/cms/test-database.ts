import { Client } from 'pg'
import { credentialValue } from './credential-store'
import { databaseProfile } from './database-profile'

export function testDatabaseSettings() {
  if (databaseProfile().mode !== 'test') throw new Error('Disposable test mode is required')
  const raw = credentialValue('DJS_DATABASE_URI')
  const marker = process.env.DJS_TEST_DATABASE_MARKER
  if (!raw || !marker || !/^[A-F0-9]{32}$/.test(marker)) throw new Error('Disposable test database URI and marker are required')
  const uri = new URL(raw)
  if (!['127.0.0.1', 'localhost'].includes(uri.hostname) || uri.pathname !== '/djs_test' || !/^postgres(?:ql)?:$/.test(uri.protocol)) {
    throw new Error('Integration tests require a dedicated loopback djs_test database')
  }
  return { raw, marker }
}

export async function assertDisposableTestDatabase(): Promise<void> {
  const { raw, marker } = testDatabaseSettings()
  const client = new Client({ connectionString: raw })
  await client.connect()
  try {
    const result = await client.query<{ marker: string }>('SELECT marker FROM djs_test_marker LIMIT 1')
    if (result.rows.length !== 1 || result.rows[0].marker !== marker) throw new Error('Disposable test database marker mismatch')
  } finally { await client.end() }
}
