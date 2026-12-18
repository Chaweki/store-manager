// The native migration runner against a scripted connection: the statements it sends, in their order, and
// what it refuses before sending any migration. The runner on PostgreSQL: every database suite (they are all created
// through scripts/migrate.ts).
import { describe, expect, it } from 'vitest'

import {
  LEDGER_EXISTS_SQL, LEDGER_SQL, MigrationFailure, MigrationRefusal, RECORD_SQL, migrationDatabase, migrationStatus, runMigrations, sql, type Migration,
} from './migrations'

type Sent = { readonly text: string; readonly values?: readonly unknown[] }
type Script = { readonly commit?: () => { rows: unknown[]; command: string }; readonly failOn?: string }

/** A connection that answers the ledger statements from `ledger` (null: no ledger table yet) and records the rest. */
function scripted(ledger: readonly { name: unknown; batch: unknown }[] | null, script: Script = {}) {
  const sent: Sent[] = []
  const client = {
    async query(text: string, values?: unknown[]) {
      sent.push(values === undefined ? { text } : { text, values })
      if (text === LEDGER_EXISTS_SQL) return { rows: [{ present: ledger !== null }] }
      if (text === LEDGER_SQL) return { rows: ledger ?? [] }
      if (text === 'COMMIT') return script.commit ? script.commit() : { rows: [], command: 'COMMIT' }
      if (script.failOn !== undefined && text === script.failOn) throw Object.assign(new Error('relation "t" already exists\nDETAIL: value 983742617'), { code: '42P07' })
      return { rows: [], command: text.split(/\s/)[0].toUpperCase() }
    },
  }
  return { client, sent, texts: () => sent.map((entry) => entry.text) }
}

const step = (name: string): Migration => ({
  name,
  up: async ({ db }) => db.execute(sql.raw(`CREATE TABLE t_${name} (id int);`)),
  down: async ({ db }) => db.execute(sql.raw(`DROP TABLE t_${name};`)),
})
const LIST = [step('20261101_000000_a'), step('20261102_000000_b'), step('20261103_000000_c')]
const each = (name: string, batch: string) => ['BEGIN', `CREATE TABLE t_${name} (id int);`, RECORD_SQL, 'COMMIT'].map((text) => (text === RECORD_SQL ? { text, values: [name, batch] } : { text }))

describe('sql tag (in place of drizzle\'s)', () => {
  it('gives the template\'s cooked text, as drizzle\'s tag did, and raw text as given', () => {
    expect(sql`CREATE TABLE "x" ("id" serial);\n  ALTER TABLE "x" ADD "y" text;`.text).toBe('CREATE TABLE "x" ("id" serial);\n  ALTER TABLE "x" ADD "y" text;')
    // Cooked, not raw: the escaped backslash reaches PostgreSQL as one backslash.
    expect(sql`SELECT E'\\n';`.text).toBe("SELECT E'\\n';")
    expect(sql.raw('DO $guard$ BEGIN NULL; END $guard$;').text).toBe('DO $guard$ BEGIN NULL; END $guard$;')
  })

  it('refuses a bound value and empty text', () => {
    const loose = sql as unknown as (strings: TemplateStringsArray, ...values: unknown[]) => unknown
    expect(() => loose`SELECT ${1};`).toThrow('A migration statement takes no bound value')
    expect(() => sql``).toThrow('non-empty SQL text')
    expect(() => sql.raw('   ')).toThrow('non-empty SQL text')
  })

  it('executes only its own texts, each as one query with no values (simple protocol: several statements allowed)', async () => {
    const { client, sent } = scripted(null)
    const db = migrationDatabase(client)
    await db.execute(sql`CREATE TABLE a (id int); CREATE TABLE b (id int);`)
    expect(sent).toEqual([{ text: 'CREATE TABLE a (id int); CREATE TABLE b (id int);' }])
    for (const forged of ['DROP TABLE a;', { text: 'DROP TABLE a;' }, null]) {
      await expect(db.execute(forged as never)).rejects.toThrow('only text made by sql or sql.raw')
    }
    expect(sent).toHaveLength(1)
  })
})

describe('runMigrations', () => {
  it('applies every migration of a new database in order, each in its own transaction with its ledger row, batch 1', async () => {
    const { client, sent } = scripted(null)
    const lines: string[] = []
    expect(await runMigrations(client, LIST, (line) => lines.push(line))).toEqual({ batch: 1, applied: LIST.map((migration) => migration.name) })
    expect(sent).toEqual([{ text: LEDGER_EXISTS_SQL }, ...LIST.flatMap((migration) => each(migration.name, '1'))])
    expect(lines.filter((line) => line.startsWith('Migrating: '))).toEqual(LIST.map((migration) => `Migrating: ${migration.name}`))
  })

  it('skips what the ledger holds and gives the rest one new batch, the highest plus one', async () => {
    const { client, sent } = scripted([{ name: LIST[0].name, batch: '1' }, { name: LIST[1].name, batch: '2' }])
    expect(await runMigrations(client, LIST)).toEqual({ batch: 3, applied: [LIST[2].name] })
    expect(sent).toEqual([{ text: LEDGER_EXISTS_SQL }, { text: LEDGER_SQL }, ...each(LIST[2].name, '3')])
  })

  it('sends no transaction when nothing is pending', async () => {
    const { client, texts } = scripted(LIST.map((migration) => ({ name: migration.name, batch: '1' })))
    const lines: string[] = []
    expect(await runMigrations(client, LIST, (line) => lines.push(line))).toEqual({ batch: null, applied: [] })
    expect(texts()).toEqual([LEDGER_EXISTS_SQL, LEDGER_SQL])
    expect(lines).toEqual(['No migrations to run.'])
  })

  it('refuses, before any migration, a development-mode row, a row this checkout does not have, or an unreadable row', async () => {
    for (const ledger of [
      [{ name: 'dev', batch: '-1' }], [{ name: LIST[0].name, batch: '-1' }], [{ name: '20261231_000000_unknown', batch: '1' }],
      [{ name: null, batch: '1' }], [{ name: LIST[0].name, batch: '1.5' }], [{ name: LIST[0].name, batch: null }],
    ]) {
      const { client, texts } = scripted(ledger)
      await expect(runMigrations(client, LIST), JSON.stringify(ledger)).rejects.toBeInstanceOf(MigrationRefusal)
      expect(texts(), JSON.stringify(ledger)).toEqual([LEDGER_EXISTS_SQL, LEDGER_SQL])
    }
  })

  it('refuses a list that is empty, out of name order, repeats a name or lacks a step', async () => {
    for (const list of [[], [LIST[1], LIST[0]], [LIST[0], LIST[0]], [{ name: 'x', up: LIST[0].up } as unknown as Migration]]) {
      const { client, sent } = scripted(null)
      await expect(runMigrations(client, list)).rejects.toBeInstanceOf(MigrationRefusal)
      expect(sent).toEqual([])
    }
  })

  it('rolls back and stops at a failing migration; the ones before it stay applied, as with Payload\'s runner', async () => {
    const { client, sent } = scripted(null, { failOn: `CREATE TABLE t_${LIST[1].name} (id int);` })
    const failure = await runMigrations(client, LIST).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MigrationFailure)
    expect(failure).toMatchObject({ migration: LIST[1].name, message: `Migration ${LIST[1].name} failed; the run stopped` })
    expect((failure as MigrationFailure).cause).toMatchObject({ code: '42P07' })
    expect(sent).toEqual([{ text: LEDGER_EXISTS_SQL }, ...each(LIST[0].name, '1'), { text: 'BEGIN' }, { text: `CREATE TABLE t_${LIST[1].name} (id int);` }, { text: 'ROLLBACK' }])
  })

  it('stops when the COMMIT is not confirmed (PostgreSQL answers ROLLBACK for an aborted transaction)', async () => {
    const { client, sent } = scripted(null, { commit: () => ({ rows: [], command: 'ROLLBACK' }) })
    await expect(runMigrations(client, LIST)).rejects.toMatchObject({ migration: LIST[0].name })
    expect(sent.map((entry) => entry.text)).toEqual([LEDGER_EXISTS_SQL, 'BEGIN', `CREATE TABLE t_${LIST[0].name} (id int);`, RECORD_SQL, 'COMMIT', 'ROLLBACK'])
  })
})

describe('migrationStatus', () => {
  it('names each migration of the checkout with the batch that applied it, or null when pending; sends no write', async () => {
    const { client, texts } = scripted([{ name: LIST[0].name, batch: '1' }])
    expect(await migrationStatus(client, LIST)).toEqual({
      migrations: [{ name: LIST[0].name, batch: 1 }, { name: LIST[1].name, batch: null }, { name: LIST[2].name, batch: null }], others: [], problem: null,
    })
    expect(texts()).toEqual([LEDGER_EXISTS_SQL, LEDGER_SQL])
    expect(await migrationStatus(scripted(null).client, LIST)).toEqual({ migrations: LIST.map((migration) => ({ name: migration.name, batch: null })), others: [], problem: null })
  })

  it('lists, without refusing, the rows migrate refuses, and says why migrate would refuse (as Payload\'s status listed)', async () => {
    const cases: [readonly { name: unknown; batch: unknown }[], string][] = [
      [[{ name: 'dev', batch: '-1' }], 'development mode'],
      [[{ name: LIST[0].name, batch: '1' }, { name: '20261231_000000_unknown', batch: '2' }], '1 migration(s) this checkout does not have'],
      [[{ name: null, batch: '1' }], 'cannot read'],
    ]
    for (const [ledger, reason] of cases) {
      const status = await migrationStatus(scripted(ledger).client, LIST)
      expect(status.problem, reason).toContain(reason)
      expect(status.others, reason).toEqual(ledger.filter((row) => row.name !== LIST[0].name).map((row) => ({ name: row.name, batch: row.batch })))
      expect(status.migrations[0].batch, reason).toBe(ledger.some((row) => row.name === LIST[0].name) ? 1 : null)
    }
  })
})
