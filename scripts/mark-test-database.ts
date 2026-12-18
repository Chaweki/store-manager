import { Client } from 'pg'

import { testDatabaseSettings } from '../src/cms/test-database'

if (process.env.DJS_ALLOW_MARK_NEW_TEST_DB !== '1') throw new Error('Explicit DJS_ALLOW_MARK_NEW_TEST_DB=1 required after creating a new disposable container')
const { raw, marker } = testDatabaseSettings()
const client = new Client({ connectionString: raw })
await client.connect()
try {
  const existing = await client.query("SELECT to_regclass('public.djs_test_marker') AS name")
  if (existing.rows[0]?.name) throw new Error('Test database is already marked; refusing to replace its marker')
  await client.query('CREATE TABLE djs_test_marker (marker text NOT NULL)')
  await client.query('INSERT INTO djs_test_marker (marker) VALUES ($1)', [marker])
  console.log('Disposable test database marked')
} finally { await client.end() }
