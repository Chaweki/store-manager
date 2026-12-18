// The migration list the native runner applies (src/migrations/index.ts) against the folder Payload's runner read
// (every .ts file but index.ts, sorted by name), and the one line of each migration that the move to the native runner
// changed. Kept out of src/migrations: Payload's runner imported every .ts file there (a test file included).
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { migrations } from '../../migrations'

const folder = fileURLToPath(new URL('../../migrations/', import.meta.url))
const files = readdirSync(folder).filter((file) => file.endsWith('.ts') && file !== 'index.ts').sort()
const NATIVE_IMPORT = "import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'"

describe('migration list', () => {
  it('index.ts lists exactly the folder\'s migrations, in the order Payload\'s runner read them', () => {
    expect(files.length).toBeGreaterThanOrEqual(12)
    expect(migrations.map((migration) => migration.name)).toEqual(files.map((file) => file.replace(/\.ts$/, '')))
    for (const migration of migrations) {
      expect(typeof migration.up, migration.name).toBe('function')
      expect(typeof migration.down, migration.name).toBe('function')
    }
  })

  it('every migration takes its sql helper from the native runner, once, and imports nothing from Payload', () => {
    for (const file of files) {
      const source = readFileSync(`${folder}${file}`, 'utf8').replace(/\r\n/g, '\n')
      expect(source.split('\n').filter((line) => line === NATIVE_IMPORT), file).toHaveLength(1)
      expect(source, file).not.toMatch(/['"](?:payload|payload\/[^'"]*|@payloadcms\/[^'"]*|@payload-config)['"]/)
    }
  })
})
