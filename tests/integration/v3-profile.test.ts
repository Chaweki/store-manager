// The V3 install profile (database/v3/) on a new server of its own (scripts/test-integration.ts, which sets
// DJS_V3_FRESH_SERVER_VERIFIED=1: `npm run test:integration -- v3-profile`, PostgreSQL 17, or `--pg=16`).
//
// The server's superuser only prepares the Supabase-like starting point: a CREATEROLE login that is NOT a superuser
// and owns a database of its own (djs_v3_profile). Everything after that runs as that installer, or as the V3 logins:
// the 13 migrations, the profile, the passwords, a fictional owner. The hold tests connect AS THE MANAGER LOGIN with
// plain SQL: exactly what a holder of the Manager database credential can do.
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { migrations } from '@/migrations'
import { hashPassword } from '@/server/auth/password'
import { admitPasswordWork, processPasswordWorkLimiter, releasePasswordWork } from '@/server/auth/password-work'
import { runMigrations } from '@/server/db/migrations'
import { V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { applyV3File, installerMemberships, installV3Profile, readV3Profile } from '../../database/v3/install'
import { readV2Pins } from '../../database/v3/verify'

const DB = 'djs_v3_profile'
const PROBE_DB = 'djs_v3_probe'
const FAILED_DB = 'djs_v3_failed'
const INSTALLER = 'djs_v3_installer'
const OWNER_EMAIL = 'owner@v3-profile.invalid'
const secret = () => randomBytes(18).toString('hex') // hex only: safe inside a quoted literal
const installerPassword = secret()
const managerPassword = secret()

const uriFor = (user: string, password: string, database: string) => {
  const u = new URL(testDatabaseSettings().raw)
  u.username = user
  u.password = password
  u.pathname = `/${database}`
  return u.toString()
}
const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }
const asInstaller = () => open(uriFor(INSTALLER, installerPassword, DB))
const asManager = () => open(uriFor('djs_v3_manager', managerPassword, DB))
const sqlCode = (e: unknown) => (e instanceof Error && 'code' in e && typeof e.code === 'string' ? `${e.code} ${e.message}` : String(e))
async function refusal(client: Client, sql: string, params: unknown[] = []): Promise<string> {
  try { await client.query(sql, params) } catch (e) { return sqlCode(e) }
  return 'no error'
}

const HOLD = 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, $5, $6, $7::jsonb)'
const CREATE = 'SELECT * FROM public.djs_create_bilingual_draft($1::text, $2, $3, $4, $5, $6, $7)'
const draft = (slug: string) => ({ slug, nameFr: 'Bague démonstration', descriptionFr: 'Pièce fictive du profil', nameAr: 'خاتم تجريبي', descriptionAr: 'قطعة وهمية' })
const createArgs = (owner: number, op: string, d: ReturnType<typeof draft>) => [owner, op, d.slug, d.nameFr, d.descriptionFr, d.nameAr, d.descriptionAr]

let admin: Client
let installed: string[] = []

beforeAll(async () => {
  if (process.env.DJS_V3_FRESH_SERVER_VERIFIED !== '1') throw new Error('Run on a new server of its own: npm run test:integration -- v3-profile')
  await assertDisposableTestDatabase()
  admin = await open(testDatabaseSettings().raw)
  const present = (await admin.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'djs\\_%'")).rows[0].n
  if (present !== 0) throw new Error('The server already holds DJS roles; the V3 profile needs a new server')
  await admin.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${installerPassword}'`)
}, 60_000)

afterAll(async () => { await admin?.end().catch(() => undefined) })

/**
 * The profile every test after the failed-install test uses: installed once, on first use (the roles are cluster-wide,
 * so it can only come after the failed install has been cleaned up). Its file-0 guard refuses if any V3 role is left.
 */
let installing: Promise<void> | undefined
const ensureInstalled = () => (installing ??= (async () => {
  await admin.query(`CREATE DATABASE ${DB} OWNER ${INSTALLER}`)
  const migrator = await asInstaller()
  try { await runMigrations(migrator, migrations) } finally { await migrator.end() }
  installed = await installV3Profile(asInstaller, { database: DB })
  const setup = await asInstaller()
  try {
    await setup.query(`ALTER ROLE djs_v3_manager PASSWORD '${managerPassword}'`)
    const permit = await admitPasswordWork(processPasswordWorkLimiter(), 'owner-bootstrap')
    let stored: { hash: string; salt: string }
    try { stored = await hashPassword(permit, secret()) } finally { releasePasswordWork(permit) }
    await setup.query("INSERT INTO public.users (email, hash, salt, role, active, login_attempts) VALUES ($1, $2, $3, 'owner', true, 0)", [OWNER_EMAIL, stored.hash, stored.salt])
  } finally { await setup.end() }
})())

describe('V3 install profile, a failed install (first: the profile is not installed yet)', () => {
  // The installer releases its self-granted SET/INHERIT memberships after a failed
  // file too. The failure is real: a function that 05-010-lifecycle.sql creates already exists, so that file fails
  // after files 00–04 committed and created their roles. The database and those roles are dropped afterwards.
  it('releases the self-granted memberships after a failed file, leaving ADMIN-only memberships in the roles already created', async () => {
    const steps = readV3Profile(process.cwd())
    const failAt = steps.findIndex((s) => s.file === '05-010-lifecycle.sql')
    expect(failAt).toBe(5)
    const created = steps.slice(0, failAt).flatMap((s) => [...s.text.matchAll(/^CREATE ROLE ([a-z_0-9]+) /gm)].map((m) => m[1])).sort()
    expect(created).toHaveLength(5)
    const asFailed = () => open(uriFor(INSTALLER, installerPassword, FAILED_DB))
    await admin.query(`CREATE DATABASE ${FAILED_DB} OWNER ${INSTALLER}`)
    try {
      const setup = await asFailed()
      try {
        await runMigrations(setup, migrations)
        await setup.query("CREATE FUNCTION public.djs_editor_lifecycle_trim(p_value pg_catalog.text) RETURNS pg_catalog.text LANGUAGE sql AS 'SELECT p_value'")
      } finally { await setup.end() }
      await expect(installV3Profile(asFailed, { database: FAILED_DB }))
        .rejects.toThrow(/^V3 install: 05-010-lifecycle\.sql failed: function "djs_editor_lifecycle_trim" already exists/)
      const c = await asFailed()
      try {
        expect((await c.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows)
          .toEqual(steps.slice(0, failAt).map((s, position) => ({ position, file: s.file })))
        const memberships = await installerMemberships(c)
        expect(memberships.map((m) => m.role).sort()).toEqual(created)
        expect(memberships.every((m) => m.admin && !m.inherit && !m.set), JSON.stringify(memberships)).toBe(true)
      } finally { await c.end() }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${FAILED_DB} WITH (FORCE)`)
      for (const role of V3_PROFILE_ROLES) await admin.query(`DROP ROLE IF EXISTS ${role}`)
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n).toBe(0)
  }, 240_000)
})

describe('V3 install profile, installed by a CREATEROLE non-superuser that owns the database', () => {
  beforeAll(ensureInstalled, 240_000)

  it('installs every file once, in manifest order, recorded in the ledger', async () => {
    const steps = readV3Profile(process.cwd())
    expect(installed).toEqual(steps.map((s) => s.file))
    const c = await asInstaller()
    try {
      const rows = (await c.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows
      expect(rows).toEqual(steps.map((s, position) => ({ position, file: s.file })))
      expect((await c.query("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")).rows[0].rolsuper).toBe(false)
    } finally { await c.end() }
  })

  it('leaves the installer with only the ADMIN membership PostgreSQL gives a role\'s creator', async () => {
    const c = await asInstaller()
    try {
      const memberships = await installerMemberships(c)
      expect(memberships).toHaveLength(11) // the nine roles of file 00, file 17's djs_v3_media_gate and file 19's djs_runtime_pricing
      expect(memberships.every((m) => m.admin && !m.inherit && !m.set)).toBe(true)
    } finally { await c.end() }
  })

  it('installs the kept V2 function texts exactly as their V2 pins: 87 equal, 6 different (the 4 helpers and the 2 functions file 19 replaces), 4 retired', async () => {
    // The pins recorded when the functions were first reviewed (database/v3/inherited-function-pins.json).
    const pins = readV2Pins(process.cwd())
    // + the five definers of 080 (090).
    expect(pins.size).toBe(97)
    const c = await asInstaller()
    let live: Map<string, { owner: string; sha256: string }>
    try {
      await c.query('BEGIN')
      await c.query('SET LOCAL search_path = pg_catalog, pg_temp')
      await c.query('SET LOCAL quote_all_identifiers = off')
      live = new Map((await c.query(`SELECT p.oid::regprocedure::text AS signature, p.proowner::regrole::text AS owner,
          encode(sha256(convert_to(pg_get_functiondef(p.oid), 'UTF8')), 'hex') AS sha256
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'`)).rows
        .map((r) => [r.signature as string, { owner: r.owner as string, sha256: r.sha256 as string }]))
      await c.query('ROLLBACK')
    } finally { await c.end() }
    const result = (signature: string) => { const f = live.get(signature); return !f ? 'ABSENT' : f.sha256 === pins.get(signature)!.sha256 ? 'MATCH' : 'DIFFERENT' }
    const by = (r: string) => [...pins.keys()].filter((s) => result(s) === r).sort()
    // 84 − djs_grant_kind and 070's activation (replaced by file 19) + the five definers of 080.
    expect(by('MATCH')).toHaveLength(87)
    expect(by('DIFFERENT')).toEqual([
      'public.djs_grant_applied(bigint,text,text,uuid,integer,text,text)', 'public.djs_grant_held(bigint,text)',
      'public.djs_grant_moved(bigint,text)', 'public.djs_grant_reads(bigint,text,uuid,integer,text,text[])',
      // Replaced by profile file 19, pinned in the contract.
      'public.djs_grant_kind(text)',
      'public.djs_product_activate_calculated_price(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text,text,text,numeric,numeric,numeric,text,text,text,text)',
    ].sort())
    expect(by('ABSENT')).toEqual([
      'public.djs_grant_consume(text,bigint,text,uuid)', 'public.djs_grant_issue(integer,text,bigint,bigint,text,uuid,integer,text,bytea,jsonb)',
      'public.djs_grant_lock_authority(integer,text,bigint)', 'public.djs_runtime_authority_hold(integer,text,bigint)',
    ])
    // Same NOLOGIN owners as V2 for every kept definer.
    for (const signature of by('MATCH')) {
      const owner = pins.get(signature)!.owner
      if (owner) expect(live.get(signature)!.owner, signature).toBe(owner)
    }
  })

  it('refuses a repeated or out-of-order file, an unconfirmed database, a session without the self-grant, and a superuser', async () => {
    const steps = readV3Profile(process.cwd())
    await expect(applyV3File(asInstaller, DB, steps[0])).rejects.toThrow(/already holds a V3 profile/)
    await expect(applyV3File(asInstaller, DB, steps[5])).rejects.toThrow(/must follow exactly the earlier files/)
    const c = await asInstaller()
    try {
      await c.query("SET createrole_self_grant = 'set, inherit'")
      expect(await refusal(c, steps[5].text)).toMatch(/djs\.v3_install_database/)
      await c.query('ROLLBACK').catch(() => undefined)
      await c.query("SELECT set_config('djs.v3_install_database', $1, false)", [DB])
      await c.query("SET createrole_self_grant = ''")
      expect(await refusal(c, steps[5].text)).toMatch(/createrole_self_grant must include set and inherit/)
      await c.query('ROLLBACK').catch(() => undefined)
    } finally { await c.end() }
    // A superuser is refused even on a database of the installer's that holds nothing yet.
    await admin.query(`CREATE DATABASE ${PROBE_DB} OWNER ${INSTALLER}`)
    try {
      const su = await open(uriFor(new URL(testDatabaseSettings().raw).username, decodeURIComponent(new URL(testDatabaseSettings().raw).password), PROBE_DB))
      try {
        await su.query("SELECT set_config('djs.v3_install_database', $1, false)", [PROBE_DB])
        await su.query("SET createrole_self_grant = 'set, inherit'")
        expect(await refusal(su, steps[0].text)).toMatch(/must not be a superuser/)
        await su.query('ROLLBACK').catch(() => undefined)
        expect((await su.query("SELECT to_regclass('public.djs_v3_install_ledger') IS NULL AS empty")).rows[0].empty).toBe(true)
      } finally { await su.end() }
    } finally { await admin.query(`DROP DATABASE ${PROBE_DB}`) }
  })

  it('refuses a database where the installer\'s default privileges grant new objects to another role (as Supabase\'s do for anon)', async () => {
    const steps = readV3Profile(process.cwd())
    await admin.query('CREATE ROLE djs_v3_probe_api NOLOGIN')
    try {
      await admin.query(`CREATE DATABASE ${PROBE_DB} OWNER ${INSTALLER}`)
      try {
        const c = await open(uriFor(INSTALLER, installerPassword, PROBE_DB))
        try {
          await c.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO djs_v3_probe_api')
          await c.query("SELECT set_config('djs.v3_install_database', $1, false)", [PROBE_DB])
          await c.query("SET createrole_self_grant = 'set, inherit'")
          expect(await refusal(c, steps[0].text)).toMatch(/default privileges grant new objects in public to other roles/)
          await c.query('ROLLBACK').catch(() => undefined)
          // A default entry that only revokes keeps the installer as its sole grantee: past this check, the order check
          // refuses next (the V3 roles exist in this cluster).
          await c.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM djs_v3_probe_api')
          await c.query('ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC')
          expect(await refusal(c, steps[0].text)).toMatch(/a V3 role already exists in this cluster/)
          await c.query('ROLLBACK').catch(() => undefined)
          expect((await c.query("SELECT to_regclass('public.djs_v3_install_ledger') IS NULL AS empty")).rows[0].empty).toBe(true)
        } finally { await c.end() }
      } finally { await admin.query(`DROP DATABASE ${PROBE_DB}`) }
    } finally { await admin.query('DROP ROLE djs_v3_probe_api') }
  })

  it('keeps the ledger unreadable to the runtime logins', async () => {
    const m = await asManager()
    try { expect(await refusal(m, 'SELECT * FROM public.djs_v3_install_ledger')).toMatch(/^42501 permission denied/) } finally { await m.end() }
  })
})

describe('V3 hold with the unchanged V2 definers, as the Manager login (a direct SQL client)', () => {
  let a: Client
  let O: number
  let session: string
  beforeAll(ensureInstalled, 240_000)
  beforeAll(async () => { a = await asManager() })
  afterAll(async () => { await a?.end().catch(() => undefined) })
  const newSession = async () => {
    const owner = (await a.query('SELECT * FROM public.djs_auth_reserve_by_email($1)', [OWNER_EMAIL])).rows[0]
    const id = randomUUID()
    await a.query('SELECT * FROM public.djs_auth_start_session($1, $2, $3, $4, NULL, $5)', [owner.user_id, owner.stored_hash, owner.stored_salt, owner.attempts, id])
    return { owner: owner.user_id as number, id }
  }

  it('known limitation L-1 (a demonstration, not a protection): the credential alone creates an owner session without the password', async () => {
    const s = await newSession()
    O = s.owner
    session = s.id
    expect((await a.query('SELECT count(*)::int AS n FROM public.users_sessions WHERE id = $1', [session])).rows[0].n).toBe(1)
  })

  it('a protected write without a hold, with a mismatched request or operation id, or under a runtime hold is refused', async () => {
    await a.query('BEGIN')
    expect(await refusal(a, CREATE, createArgs(O, randomUUID(), draft('v302-t1')))).toMatch(/^42501 Operation refused/)
    await a.query('ROLLBACK')
    const op5 = randomUUID()
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'product.createDraft', op5, null, null, JSON.stringify(draft('v302-t5'))])
    expect(await refusal(a, CREATE, createArgs(O, op5, draft('v302-t5-other')))).toMatch(/^42501/)
    await a.query('ROLLBACK')
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'product.createDraft', randomUUID(), null, null, JSON.stringify(draft('v302-t5b'))])
    expect(await refusal(a, CREATE, createArgs(O, randomUUID(), draft('v302-t5b')))).toMatch(/^42501/)
    await a.query('ROLLBACK')
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'runtime', randomUUID(), null, null, '{}'])
    expect(await refusal(a, CREATE, createArgs(O, randomUUID(), draft('v302-t6')))).toMatch(/^42501/)
    await a.query('ROLLBACK')
  })

  let product: number
  let committedOp: string
  let committedDraft: ReturnType<typeof draft>
  it('a hold then a create: one product, the hold applied; one write per hold; one hold per transaction, of any kind', async () => {
    committedOp = randomUUID(); committedDraft = draft('v302-t2')
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'product.createDraft', committedOp, null, null, JSON.stringify(committedDraft)])
    const created = (await a.query(CREATE, createArgs(O, committedOp, committedDraft))).rows[0]
    const applied = (await a.query('SELECT applied_at IS NOT NULL AS applied FROM public.djs_v3_holds WHERE operation_id = $1', [committedOp])).rows[0].applied
    await a.query('COMMIT')
    expect(created.stable_id).toMatch(/^DEMO-CMS-/)
    expect(applied).toBe(true)
    product = created.product_id
    const op3 = randomUUID(); const d3 = draft('v302-t3')
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'product.createDraft', op3, null, null, JSON.stringify(d3)])
    await a.query(CREATE, createArgs(O, op3, d3))
    await a.query('SAVEPOINT s')
    expect(await refusal(a, CREATE, createArgs(O, op3, d3))).toMatch(/^42501/)
    await a.query('ROLLBACK')
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'runtime', randomUUID(), null, null, '{}'])
    expect(await refusal(a, HOLD, [O, session, 'runtime', randomUUID(), null, null, '{}'])).toMatch(/^DG002 grant-refused/)
    await a.query('ROLLBACK')
    // The V3 runtime hold returns true, as V2's did, and it is the transaction's one hold.
    await a.query('BEGIN')
    expect((await a.query('SELECT public.djs_runtime_authority_hold($1, $2) AS held', [O, session])).rows[0].held).toBe(true)
    expect(await refusal(a, HOLD, [O, session, 'product.createDraft', randomUUID(), null, null, JSON.stringify(draft('v302-t4b'))])).toMatch(/^DG002 grant-refused/)
    await a.query('ROLLBACK')
  })

  it('the unchanged lifecycle definer refuses a stale revision and replays a committed operation', async () => {
    const token = (await a.query("SELECT e.epoch || '.' || r.revision::text AS t FROM public.djs_product_revisions r CROSS JOIN public.djs_revision_epoch e WHERE r.product_id = $1", [product])).rows[0].t as string
    const stale = token.replace(/\.(\d+)$/, (_m, n: string) => `.${Number(n) + 41}`)
    const opStale = randomUUID()
    await a.query('BEGIN')
    await a.query(HOLD, [O, session, 'product.deleteDraft', opStale, product, stale, '{}'])
    expect(await refusal(a, 'SELECT * FROM public.djs_product_delete_draft($1, $2, $3, $4, $5)', [O, session, opStale, product, stale])).toMatch(/^DJ004 mutation-revision-stale/)
    await a.query('ROLLBACK')
    const op8 = randomUUID()
    const run = async () => {
      await a.query('BEGIN')
      await a.query(HOLD, [O, session, 'product.deleteDraft', op8, product, token, '{}'])
      const row = (await a.query('SELECT * FROM public.djs_product_delete_draft($1, $2, $3, $4, $5)', [O, session, op8, product, token])).rows[0]
      await a.query('COMMIT')
      return row
    }
    const first = await run()
    const second = await run()
    expect([first.replayed, first.deleted, second.replayed]).toEqual([false, true, true])
  })

  it('a rolled-back savepoint\'s hold opens nothing; a committed hold never opens a later transaction', async () => {
    const op9 = randomUUID(); const d9 = draft('v302-t9')
    await a.query('BEGIN')
    await a.query('SAVEPOINT before_hold')
    await a.query(HOLD, [O, session, 'product.createDraft', op9, null, null, JSON.stringify(d9)])
    await a.query('ROLLBACK TO SAVEPOINT before_hold')
    expect(await refusal(a, CREATE, createArgs(O, op9, d9))).toMatch(/^42501/)
    await a.query('ROLLBACK')
    await a.query('BEGIN')
    expect(await refusal(a, CREATE, createArgs(O, committedOp, committedDraft))).toMatch(/^42501/)
    await a.query('ROLLBACK')
  })

  it('the Manager login cannot forge, alter or erase holds or the gate', async () => {
    for (const sql of [
      "INSERT INTO public.djs_v3_holds (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, request_fingerprint, taken_at) VALUES (pg_current_xact_id(), 'runtime', 'runtime', 1, 'x1234567', gen_random_uuid(), 'sql1:sha256:' || repeat('0', 64), now())",
      'UPDATE public.djs_v3_holds SET applied_at = NULL', 'UPDATE public.djs_v3_write_gate SET open = true', 'DELETE FROM public.djs_v3_holds',
    ]) expect(await refusal(a, sql), sql).toMatch(/^42501 permission denied/)
  })

  it('a sign-out waits for an in-flight write, then the session can no longer hold', async () => {
    const b = await asManager()
    try {
      const op = randomUUID(); const d = draft('v302-t12')
      await a.query('BEGIN')
      await a.query(HOLD, [O, session, 'product.createDraft', op, null, null, JSON.stringify(d)])
      const t0 = Date.now()
      const signOut = b.query('SELECT * FROM public.djs_auth_sign_out($1, $2)', [O, session]).then(() => Date.now() - t0)
      await sleep(1500)
      await a.query(CREATE, createArgs(O, op, d))
      await a.query('COMMIT')
      expect(await signOut).toBeGreaterThanOrEqual(1400)
      await a.query('BEGIN')
      expect(await refusal(a, HOLD, [O, session, 'runtime', randomUUID(), null, null, '{}'])).toMatch(/^DG002 grant-refused/)
      await a.query('ROLLBACK')
    } finally { await b.end() }
  })

  it('known limitation L-1 (a demonstration, not a protection): the credential plus a live session id read from users_sessions writes', async () => {
    const s = await newSession()
    const known = (await a.query('SELECT id FROM public.users_sessions WHERE _parent_id = $1 ORDER BY created_at DESC LIMIT 1', [s.owner])).rows[0].id
    const op = randomUUID(); const d = draft('v302-sa04b')
    await a.query('BEGIN')
    await a.query(HOLD, [O, known, 'product.createDraft', op, null, null, JSON.stringify(d)])
    const made = (await a.query(CREATE, createArgs(O, op, d))).rows[0]
    await a.query('COMMIT')
    expect(made.product_id).toBeGreaterThan(0)
  })

  it('exact write limits under concurrency, 60 per session and 300 per owner per 60 s; rolled-back holds are not counted', async () => {
    const s = (await newSession()).id
    await sleep(61_000) // earlier holds leave the 60 s window
    const attempt = async (sess: string) => {
      const c = await asManager()
      try { await c.query('BEGIN'); await c.query(HOLD, [O, sess, 'runtime', randomUUID(), null, null, '{}']); await c.query('COMMIT'); return 'ok' } catch (e) {
        await c.query('ROLLBACK').catch(() => undefined)
        return (e as { code?: string }).code ?? 'error'
      } finally { await c.end() }
    }
    const burst = async (n: number, sessionFor: (i: number) => string, width: number) => {
      const out: string[] = []
      let next = 0
      await Promise.all(Array.from({ length: width }, async () => { while (next < n) { const i = next++; out.push(await attempt(sessionFor(i))) } }))
      return out
    }
    const count = async () => (await a.query('SELECT count(*)::int AS n FROM public.djs_v3_holds WHERE session_id = $1', [s])).rows[0].n
    const before = await count()
    for (let i = 0; i < 5; i++) { await a.query('BEGIN'); await a.query(HOLD, [O, s, 'runtime', randomUUID(), null, null, '{}']); await a.query('ROLLBACK') }
    expect(await count()).toBe(before)
    let out = await burst(70, () => s, 20)
    expect([out.filter((x) => x === 'ok').length, out.filter((x) => x === 'DG008').length]).toEqual([60, 10])
    await sleep(61_000)
    const sessions: string[] = []
    for (let i = 0; i < 6; i++) sessions.push((await newSession()).id)
    out = await burst(301, (i) => sessions[i % 6], 25)
    expect([out.filter((x) => x === 'ok').length, out.filter((x) => x === 'DG008').length]).toEqual([300, 1])
  }, 300_000)
})
