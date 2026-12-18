// The native migration runner.
//
// It replaces Payload 3.90.2's runner (`migrate` of @payloadcms/drizzle, which scripts/migrate.ts started through
// payload/bin.js) with the same ledger and the same SQL:
// - **The ledger** stays `public.payload_migrations` (id, name, batch, updated_at, created_at), with its name and row
//   format: one row per applied migration, written in that migration's own transaction. One run's rows share one
//   batch, the highest batch already recorded plus one.
// - **The migrations** are src/migrations/index.ts, in its order. Payload read the folder's files sorted by name;
//   src/server/db/migration-list.test.ts keeps the two equal.
// - **The SQL is unchanged.** Each migration's `up({ db })` sends its text through `db.execute`. `sql` below gives
//   exactly the text drizzle's tag gave (the template's cooked string; no bound value is allowed, and none of the
//   migrations has one), and `sql.raw` gives its argument. `execute` sends the text as one simple-protocol query, as
//   drizzle's node-postgres session did, so a migration may hold several statements.
// - **One transaction per migration:** BEGIN, `up`, the ledger row, COMMIT, as Payload's runner. The COMMIT's own
//   answer is checked, so a commit that did not happen stops the run (Payload's adapter returned normally even when
//   COMMIT failed, src/cms/gold-quotes.ts). Any failure rolls the migration back and stops the run.
// - **Refused before `migrate` runs anything:** a development-mode row (batch -1 or the name `dev`), where Payload asked
//   interactively; a ledger row this checkout does not know; an unreadable row. The local installer refuses all three
//   before any change (database/v3/local.ts, the `problem` that `migrationStatus` reports). `migrate status` refuses
//   none of them: it lists such rows and says why `migrate` would refuse, as Payload's status listed the checkout
//   without refusing.
// - **The ledger is addressed as `public.payload_migrations`,** where Payload found it through the search_path.
// - **One connection for the whole run** (scripts/migrate.ts): a session-level `SET` in a migration would reach the
//   migrations after it, so a migration uses `SET LOCAL` only.
// - **No lock** against a second runner, as with Payload's: run one at a time.
// - **No `down` command:** rolling a migration back destroys data. Tests call a migration's `down` themselves, through
//   `migrationDatabase`.
//
// The connection is injected; scripts/migrate.ts opens it under its profile rules (local, test or hosted migration
// role). It is a plain connection of the schema owner: the native connection provider (pool.ts) refuses transaction
// control on its `query` and refuses an owner login, both by design.
import type { Queryable } from './queryable'

const BRAND: unique symbol = Symbol('djs.migration-sql')

/** A migration's SQL text, as `sql` or `sql.raw` made it. */
export type MigrationSql = { readonly [BRAND]: true; readonly text: string }

function migrationSql(text: unknown): MigrationSql {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('A migration statement must be non-empty SQL text')
  return Object.freeze({ [BRAND]: true as const, text })
}

function isMigrationSql(value: unknown): value is MigrationSql {
  return typeof value === 'object' && value !== null && (value as { [BRAND]?: unknown })[BRAND] === true && typeof (value as { text?: unknown }).text === 'string'
}

type SqlTag = {
  /** The template's cooked text. A migration statement takes no bound value: `${…}` is refused, by type and at run time. */
  (strings: TemplateStringsArray, ...values: never[]): MigrationSql
  /** The text as given (a migration that builds its SQL as a string, as the pricing guard locks do). */
  raw(text: string): MigrationSql
}

/** The migrations' SQL tag, in place of drizzle's (`sql` of @payloadcms/db-postgres, which the migrations used before). */
export const sql: SqlTag = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]): MigrationSql => {
    if (values.length > 0 || strings.length !== 1) throw new Error('A migration statement takes no bound value')
    return migrationSql(strings[0])
  },
  { raw: (text: string): MigrationSql => migrationSql(text) },
)

/** What a migration's `up` and `down` receive: `db.execute(sql…)` and nothing else. */
export type MigrationDatabase = { readonly execute: (query: MigrationSql) => Promise<void> }
export type MigrateUpArgs = { readonly db: MigrationDatabase }
export type MigrateDownArgs = MigrateUpArgs

export type Migration = {
  readonly name: string
  readonly up: (args: MigrateUpArgs) => Promise<void>
  readonly down: (args: MigrateDownArgs) => Promise<void>
}

/** The executor a migration runs against: each text sent as one query with no values (pg's simple protocol). */
export function migrationDatabase(client: Queryable): MigrationDatabase {
  return Object.freeze({
    async execute(query: MigrationSql): Promise<void> {
      if (!isMigrationSql(query)) throw new Error('A migration executes only text made by sql or sql.raw')
      await client.query(query.text)
    },
  })
}

/** A refusal before anything ran; the message names no value of the database. */
export class MigrationRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MigrationRefusal'
  }
}

/**
 * A migration that failed; the run stopped there. A migration and its ledger row commit or roll back together, so the
 * ledger says whether it was applied (a connection lost during COMMIT leaves that outcome to read there). `cause` is
 * the driver's error.
 */
export class MigrationFailure extends Error {
  readonly migration: string
  constructor(migration: string, cause: unknown) {
    super(`Migration ${migration} failed; the run stopped`, { cause })
    this.name = 'MigrationFailure'
    this.migration = migration
  }
}

export type LedgerRow = { readonly name: string; readonly batch: number }
export type MigrationState = { readonly name: string; readonly batch: number | null }
export type MigrationRun = { readonly batch: number | null; readonly applied: readonly string[] }
/** A ledger row as read (`batch` as text), for the rows `migrate status` lists beside the checkout's. */
export type LedgerEntry = { readonly name: string | null; readonly batch: string | null }
export type MigrationStatus = {
  /** Each migration of the checkout, with the batch that applied it, or null when pending. */
  readonly migrations: readonly MigrationState[]
  /** The ledger rows that are not an applied migration of this checkout: unknown names, development-mode rows, unreadable rows. */
  readonly others: readonly LedgerEntry[]
  /** Why `migrate` would refuse this ledger, or null. */
  readonly problem: string | null
}

export const LEDGER_EXISTS_SQL = "SELECT pg_catalog.to_regclass('public.payload_migrations') IS NOT NULL AS present"
export const LEDGER_SQL = 'SELECT name, batch::text AS batch FROM public.payload_migrations ORDER BY id'
export const RECORD_SQL = 'INSERT INTO public.payload_migrations (name, batch) VALUES ($1::varchar, $2::numeric)'

/** The checkout's list: non-empty, every name a string once, in ascending order (Payload's folder order). */
function checkList(migrations: readonly Migration[]): void {
  if (!Array.isArray(migrations) || migrations.length === 0) throw new MigrationRefusal('This checkout has no migrations')
  let previous = ''
  for (const migration of migrations) {
    if (typeof migration?.name !== 'string' || migration.name === '' || typeof migration.up !== 'function' || typeof migration.down !== 'function') {
      throw new MigrationRefusal('The migration list holds an entry without a name, up and down')
    }
    if (migration.name <= previous) throw new MigrationRefusal('The migration list is not in ascending name order, or repeats a name')
    previous = migration.name
  }
}

/** The ledger's rows as read, or null when there is no ledger yet (a new database). */
async function readLedger(client: Queryable): Promise<LedgerEntry[] | null> {
  const present = (await client.query(LEDGER_EXISTS_SQL)).rows[0] as { present?: unknown } | undefined
  if (present?.present !== true) return null
  return (await client.query(LEDGER_SQL)).rows.map((row) => {
    const { name, batch } = row as { name?: unknown; batch?: unknown }
    return { name: typeof name === 'string' ? name : null, batch: typeof batch === 'string' ? batch : null }
  })
}

/** The row with its batch as an integer, or null when it cannot be read as one. */
function readable(entry: LedgerEntry): LedgerRow | null {
  if (entry.name === null || entry.batch === null || !/^-?[0-9]+$/.test(entry.batch)) return null
  const batch = Number(entry.batch)
  return Number.isSafeInteger(batch) ? { name: entry.name, batch } : null
}

const isDevelopmentRow = (row: LedgerRow) => row.name === 'dev' || row.batch === -1

/** Why `migrate` refuses this ledger, or null: what Payload's runner prompted for (a dev row) or ignored (a row it did not know). */
function ledgerProblem(migrations: readonly Migration[], entries: readonly LedgerEntry[]): string | null {
  const rows = entries.map(readable)
  if (rows.some((row) => row === null)) return 'payload_migrations holds a row this runner cannot read'
  if ((rows as LedgerRow[]).some(isDevelopmentRow)) return 'The schema was pushed in development mode (a dev batch in payload_migrations)'
  const known = new Set(migrations.map((migration) => migration.name))
  const unknown = (rows as LedgerRow[]).filter((row) => !known.has(row.name)).length
  if (unknown > 0) return `The database has ${unknown} migration(s) this checkout does not have`
  return null
}

/**
 * `migrate status`: each migration of the checkout with the batch that applied it (null when pending), the ledger rows
 * that are not one of them, and why `migrate` would refuse, if it would. It refuses nothing about the ledger, as
 * Payload's status did not, and writes nothing.
 */
export async function migrationStatus(client: Queryable, migrations: readonly Migration[]): Promise<MigrationStatus> {
  checkList(migrations)
  const entries = (await readLedger(client)) ?? []
  const known = new Set(migrations.map((migration) => migration.name))
  const applied = entries.flatMap((entry) => {
    const row = readable(entry)
    return row && known.has(row.name) && !isDevelopmentRow(row) ? [row] : []
  })
  return {
    migrations: migrations.map((migration) => ({ name: migration.name, batch: applied.find((row) => row.name === migration.name)?.batch ?? null })),
    others: entries.filter((entry) => !applied.some((row) => row.name === entry.name && String(row.batch) === entry.batch)),
    problem: ledgerProblem(migrations, entries),
  }
}

/**
 * Applies every pending migration, in order, each in its own transaction with its ledger row (`migrate`). Returns the
 * batch and the names applied; `batch` is null when nothing was pending. Throws `MigrationRefusal` before anything
 * runs, or `MigrationFailure` for the migration that failed (not committed with its ledger row; the ones before it stay
 * applied, as with Payload's runner).
 */
export async function runMigrations(client: Queryable, migrations: readonly Migration[], log: (line: string) => void = () => undefined): Promise<MigrationRun> {
  checkList(migrations)
  const entries = (await readLedger(client)) ?? []
  const problem = ledgerProblem(migrations, entries)
  if (problem !== null) throw new MigrationRefusal(`${problem}; nothing was run`)
  const rows = entries.map((entry) => readable(entry) as LedgerRow)
  const pending = migrations.filter((migration) => !rows.some((row) => row.name === migration.name))
  if (pending.length === 0) {
    log('No migrations to run.')
    return { batch: null, applied: [] }
  }
  const batch = rows.reduce((highest, row) => Math.max(highest, row.batch), 0) + 1
  const db = migrationDatabase(client)
  const applied: string[] = []
  for (const migration of pending) {
    const started = Date.now()
    log(`Migrating: ${migration.name}`)
    try {
      await client.query('BEGIN')
      await migration.up({ db })
      await client.query(RECORD_SQL, [migration.name, String(batch)])
      const committed = await client.query('COMMIT')
      if (committed.command !== 'COMMIT') throw new Error('The migration transaction did not commit')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw new MigrationFailure(migration.name, error)
    }
    applied.push(migration.name)
    log(`Migrated:  ${migration.name} (${Date.now() - started}ms)`)
  }
  return { batch, applied }
}
