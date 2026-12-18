// The shared draft nonce's SQL contract (database/v3/profile/16-draft-nonces.sql), on a new server of its own
// (scripts/test-integration.ts). Real PostgreSQL transactions on independent direct connections for the contract,
// concurrency and limits; the Manager's guarded provider (local development configuration, through a loopback TCP
// forwarder the outage test closes) where the application path matters.
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { consumeDatabaseNonce, issueDatabaseNonce, NONCE_CONSUME_SQL, NONCE_ISSUE_SQL, tokenDigest } from '@/cms/draft-nonce-store'
import { nativeOwnerSession } from '@/cms/native-auth'
import { managerNativeConfiguration } from '@/cms/native-database'
import { signIn } from '@/server/auth/login'
import { sessionSigningKey } from '@/server/auth/session-token'
import { revealSessionToken, signOut } from '@/server/auth/sessions'
import { createNativeConnectionProvider, type NativeConnectionProvider } from '@/server/db/pool'
import { runV3Creation } from '@/writer/v3-operations'
import { installerMemberships } from '../../database/v3/install'
import { INSTALLER, OWNER_EMAIL, prepareLocalFixture, startForwarder, type LocalFixture } from './v3-local-fixture'

const DATABASE = 'djs_v3_nonce_it'
let fx: LocalFixture
let db: NativeConnectionProvider
const token = () => randomBytes(32).toString('hex')
const digest = () => randomBytes(32).toString('hex')
const open = async (user: string, password: string) => { const c = new Client({ connectionString: fx.uriFor(user, password) }); c.on('error', () => undefined); await c.connect(); return c }
const asManager = () => open('djs_v3_manager', fx.passwords.manager)
const asInstaller = () => open(INSTALLER, fx.passwords.installer)
const deps = () => ({ signingKey: sessionSigningKey(fx.secret), now: () => Date.now() })
type Owner = { ownerId: number; sessionId: string; token: string }
async function signInOwner(email = OWNER_EMAIL, password = fx.passwords.owner): Promise<Owner> {
  const sessionToken = revealSessionToken(await signIn(db, { email, password }, deps()))
  const session = await nativeOwnerSession(db, sessionToken)
  if (!session) throw new Error('no session')
  return { ownerId: session.user.id, sessionId: session.user._sid, token: sessionToken }
}
const ids = (o: Owner) => ({ ownerId: o.ownerId, sessionId: o.sessionId })
async function issue(c: Client, o: Owner, nonce: string, binding: string): Promise<void> { await c.query(NONCE_ISSUE_SQL, [o.ownerId, o.sessionId, tokenDigest(nonce), binding]) }
async function consume(c: Client, o: { ownerId: number; sessionId: string }, nonce: string, binding: string): Promise<string> { return (await c.query(NONCE_CONSUME_SQL, [o.ownerId, o.sessionId, tokenDigest(nonce), binding])).rows[0].outcome as string }
const sqlCode = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error')
const rows = async (sql: string, values: unknown[] = []) => (await fx.admin.query(sql, values)).rows
const live = async () => Number((await rows('SELECT count(*)::int AS n FROM public.djs_v3_draft_nonces WHERE expires_at > pg_catalog.clock_timestamp()'))[0].n)
const backdate = (nonce: string) => fx.admin.query("UPDATE public.djs_v3_draft_nonces SET issued_at = issued_at - interval '31 seconds', expires_at = expires_at - interval '31 seconds' WHERE nonce_hash = $1", [tokenDigest(nonce)])

let owner: Owner
let manager: Client
beforeAll(async () => {
  fx = await prepareLocalFixture(DATABASE)
  const local = managerNativeConfiguration(fx.managerEnv(fx.forwarder.port))
  if (!local) throw new Error('no local Manager configuration')
  db = createNativeConnectionProvider(local.settings, local.policy)
  vi.stubEnv('DJS_RUNTIME_IDENTITY', 'manager'); vi.stubEnv('DJS_PAYLOAD_SECRET', fx.secret)
  owner = await signInOwner()
  manager = await asManager()
}, 600_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await manager?.end().catch(() => undefined)
  await db?.close().catch(() => undefined)
  await fx?.close()
})

describe('the shared draft nonce (profile file 16): contract', () => {
  it('issues and consumes once: valid, then invalid (replay); the table holds digests only, 30 s apart on database time', async () => {
    const nonce = token(); const binding = digest()
    await issue(manager, owner, nonce, binding)
    const [row] = await rows('SELECT nonce_hash, owner_id, session_id, binding, (expires_at - issued_at)::pg_catalog.text AS ttl, issued_at <= pg_catalog.clock_timestamp() AS past FROM public.djs_v3_draft_nonces WHERE nonce_hash = $1', [tokenDigest(nonce)])
    expect(row).toEqual({ nonce_hash: tokenDigest(nonce), owner_id: owner.ownerId, session_id: owner.sessionId, binding, ttl: '00:00:30', past: true })
    expect(JSON.stringify(await rows('SELECT * FROM public.djs_v3_draft_nonces'))).not.toContain(nonce)
    expect(await consume(manager, owner, nonce, binding)).toBe('valid')
    expect(await consume(manager, owner, nonce, binding)).toBe('invalid')
    expect(await rows('SELECT 1 FROM public.djs_v3_draft_nonces WHERE nonce_hash = $1', [tokenDigest(nonce)])).toEqual([])
  })

  it('expired (back-dated by the installer), another owner, another session, another binding: refused and removed (single use also on a mismatch); unknown or malformed: invalid', async () => {
    const other = await signInOwner()
    const cases: Array<[string, (n: string, b: string) => Promise<string>, string]> = [
      ['expired', async (n, b) => { await backdate(n); return consume(manager, owner, n, b) }, 'expired'],
      ['another session', (n, b) => consume(manager, ids(other), n, b), 'mismatch'],
      ['another owner', (n, b) => consume(manager, { ownerId: owner.ownerId + 1000, sessionId: owner.sessionId }, n, b), 'mismatch'],
      ['another binding', (n) => consume(manager, owner, n, digest()), 'mismatch'],
    ]
    for (const [label, attempt, outcome] of cases) {
      const nonce = token(); const binding = digest()
      await issue(manager, owner, nonce, binding)
      expect(await attempt(nonce, binding), label).toBe(outcome)
      expect(await consume(manager, owner, nonce, binding), `${label}: consumed`).toBe('invalid')
    }
    expect(await consume(manager, owner, token(), digest()), 'unknown').toBe('invalid')
    for (const malformed of ['', 'A'.repeat(64), 'a'.repeat(63), "'; DROP TABLE public.djs_v3_draft_nonces; --"]) {
      expect((await manager.query(NONCE_CONSUME_SQL, [owner.ownerId, owner.sessionId, malformed, digest()])).rows[0].outcome, 'malformed').toBe('invalid')
    }
  })

  it('refuses invalid issuance input (DG001) and a session that is not live (DG002); nothing is written', async () => {
    const before = Number((await rows('SELECT count(*)::int AS n FROM public.djs_v3_draft_nonces'))[0].n)
    const bad: Array<[unknown[], string]> = [
      [[owner.ownerId, owner.sessionId, 'A'.repeat(64), digest()], 'DG001'],
      [[owner.ownerId, owner.sessionId, digest(), 'xyz'], 'DG001'],
      [[owner.ownerId, 'bad session id!', digest(), digest()], 'DG001'],
      [[owner.ownerId, 'a'.repeat(65), digest(), digest()], 'DG001'],
      [[0, owner.sessionId, digest(), digest()], 'DG001'],
      [[owner.ownerId, randomUUID(), digest(), digest()], 'DG002'],
      [[owner.ownerId + 1000, owner.sessionId, digest(), digest()], 'DG002'],
    ]
    for (const [values, code] of bad) expect(await sqlCode(manager.query(NONCE_ISSUE_SQL, values)), JSON.stringify(values).slice(0, 60)).toBe(code)
    expect(Number((await rows('SELECT count(*)::int AS n FROM public.djs_v3_draft_nonces'))[0].n)).toBe(before)
  })

  it('a session revoked between issuance and consumption: the nonce answers « session » (and is removed); no new nonce for it (DG002)', async () => {
    const revoked = await signInOwner()
    const nonce = token(); const binding = digest()
    await issue(manager, revoked, nonce, binding)
    await signOut(db, revoked.token, deps())
    expect(await consume(manager, revoked, nonce, binding)).toBe('session')
    expect(await consume(manager, revoked, nonce, binding)).toBe('invalid')
    expect(await sqlCode(issue(manager, revoked, token(), digest()))).toBe('DG002')
  })
})

describe('the shared draft nonce: concurrency, limits and clean-up (independent connections)', () => {
  it('concurrent consumption of one nonce on eight connections: exactly one « valid », seven « invalid »', async () => {
    const clients = await Promise.all(Array.from({ length: 8 }, asManager))
    try {
      for (let round = 0; round < 5; round++) {
        const nonce = token(); const binding = digest()
        await issue(manager, owner, nonce, binding)
        const outcomes = await Promise.all(clients.map((c) => consume(c, owner, nonce, binding)))
        expect(outcomes.filter((o) => o === 'valid'), `round ${round}: ${outcomes.join(',')}`).toHaveLength(1)
        expect(outcomes.filter((o) => o === 'invalid')).toHaveLength(7)
      }
    } finally { await Promise.all(clients.map((c) => c.end())) }
  })

  it('concurrent issuance cannot exceed the limits: 40 at once for one session → 32 issued, 8 refused (DG008); 160 over five sessions → 128 for the owner; the table stops at 1000; the time each issuance waits is measured', async () => {
    await fx.admin.query('DELETE FROM public.djs_v3_draft_nonces')
    const clients = await Promise.all(Array.from({ length: 16 }, asManager))
    try {
      const burst = async (o: Owner, n: number) => {
        const started = Date.now()
        const times: number[] = []
        const codes = await Promise.all(Array.from({ length: n }, (_, i) => { const t0 = Date.now(); return sqlCode(issue(clients[i % clients.length], o, token(), digest())).finally(() => times.push(Date.now() - t0)) }))
        times.sort((a, b) => a - b)
        return { codes, ms: Date.now() - started, p50: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)] }
      }
      const one = await burst(owner, 40)
      expect([one.codes.filter((c) => c === 'ok').length, one.codes.filter((c) => c === 'DG008').length], one.codes.join(',')).toEqual([32, 8])
      expect(Number((await rows('SELECT count(*)::int AS n FROM public.djs_v3_draft_nonces WHERE session_id = $1', [owner.sessionId]))[0].n)).toBe(32)
      console.info(`nonce issuance, 40 concurrent on 16 connections: ${one.ms} ms in all, p50 ${one.p50} ms, p95 ${one.p95} ms`)
      await fx.admin.query('DELETE FROM public.djs_v3_draft_nonces')
      const sessions = [owner, ...await Promise.all(Array.from({ length: 4 }, () => signInOwner()))]
      const results = await Promise.all(sessions.map((s) => burst(s, 32)))
      expect(results.flatMap((r) => r.codes).filter((c) => c === 'ok').length).toBe(128)
      expect(Number((await rows('SELECT count(*)::int AS n FROM public.djs_v3_draft_nonces WHERE owner_id = $1', [owner.ownerId]))[0].n)).toBe(128)
      // The table limit: 990 live rows of other (synthetic) owners, then 20 issuances at once → 10 issued.
      await fx.admin.query('DELETE FROM public.djs_v3_draft_nonces')
      await fx.admin.query(`INSERT INTO public.djs_v3_draft_nonces (nonce_hash, owner_id, session_id, binding, issued_at, expires_at)
        SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('filler' || g::pg_catalog.text, 'UTF8')), 'hex'), 100000 + g / 100, 'fillersession-' || (g / 30)::pg_catalog.text,
               pg_catalog.repeat('b', 64), t.now, t.now + interval '30 seconds' FROM pg_catalog.generate_series(1, 990) g CROSS JOIN (SELECT pg_catalog.clock_timestamp() AS now) t`)
      const table = await burst(owner, 20)
      expect(table.codes.filter((c) => c === 'ok').length, table.codes.join(',')).toBe(10)
      expect(await live()).toBe(1000)
    } finally {
      await Promise.all(clients.map((c) => c.end()))
      await fx.admin.query('DELETE FROM public.djs_v3_draft_nonces')
    }
  })

  it('clean-up at issuance removes expired rows only: back-dated rows go, valid rows stay and are still usable', async () => {
    const valid = Array.from({ length: 3 }, () => ({ nonce: token(), binding: digest() }))
    const expired = Array.from({ length: 2 }, () => ({ nonce: token(), binding: digest() }))
    for (const n of [...valid, ...expired]) await issue(manager, owner, n.nonce, n.binding)
    for (const n of expired) await backdate(n.nonce)
    await issue(manager, owner, token(), digest()) // any issuance cleans up
    const present = (await rows('SELECT nonce_hash FROM public.djs_v3_draft_nonces')).map((r) => r.nonce_hash as string)
    for (const n of expired) expect(present, 'expired removed').not.toContain(tokenDigest(n.nonce))
    for (const n of valid) expect(present, 'valid kept').toContain(tokenDigest(n.nonce))
    for (const n of valid) expect(await consume(manager, owner, n.nonce, n.binding)).toBe('valid')
    await fx.admin.query('DELETE FROM public.djs_v3_draft_nonces')
  })
})

describe('the shared draft nonce and the product operation (the application path, guarded provider)', () => {
  const fields = () => ({ slug: `v3-nonce-${randomBytes(6).toString('hex')}`, nameFr: 'Bague fictive', nameAr: 'خاتم خيالي', descriptionFr: 'Texte fictif.', descriptionAr: 'نص خيالي.' })
  const products = async () => Number((await rows('SELECT count(*)::int AS n FROM public.jewelry_products'))[0].n)

  it('consumption is committed before the operation: an operation refused afterwards (write gate closed) does not restore the nonce; the retry needs a new one and the operation id replays once', async () => {
    const binding = digest()
    const first = await issueDatabaseNonce(db, ids(owner), binding)
    expect(first.kind).toBe('issued')
    const operationId = randomUUID(); const input = fields()
    await fx.admin.query('UPDATE public.djs_v3_write_gate SET open = false WHERE id = 1')
    try {
      expect(await consumeDatabaseNonce(db, ids(owner), (first as { nonce: string }).nonce, binding)).toBe('valid')
      const refused = await runV3Creation(db, ids(owner), input, operationId)
      expect(refused.status, JSON.stringify(refused.body)).toBeGreaterThanOrEqual(500)
    } finally { await fx.admin.query('UPDATE public.djs_v3_write_gate SET open = true WHERE id = 1') }
    expect(await consumeDatabaseNonce(db, ids(owner), (first as { nonce: string }).nonce, binding), 'still consumed').toBe('invalid')
    const before = await products()
    const second = await issueDatabaseNonce(db, ids(owner), binding)
    expect(await consumeDatabaseNonce(db, ids(owner), (second as { nonce: string }).nonce, binding)).toBe('valid')
    const created = await runV3Creation(db, ids(owner), input, operationId)
    expect(created.status).toBe(201)
    const third = await issueDatabaseNonce(db, ids(owner), binding)
    expect(await consumeDatabaseNonce(db, ids(owner), (third as { nonce: string }).nonce, binding)).toBe('valid')
    const replayed = await runV3Creation(db, ids(owner), input, operationId)
    expect([replayed.status, replayed.body.productId]).toEqual([201, created.body.productId])
    expect(await products(), 'one product for the operation').toBe(before + 1)
  })

  it('a session revoked after a valid consumption cannot create: the operation\'s own hold refuses it (DG002), nothing is written', async () => {
    const session = await signInOwner()
    const binding = digest()
    const issued = await issueDatabaseNonce(db, ids(session), binding)
    expect(await consumeDatabaseNonce(db, ids(session), (issued as { nonce: string }).nonce, binding)).toBe('valid')
    await signOut(db, session.token, deps())
    const before = await products()
    const refused = await runV3Creation(db, ids(session), fields(), randomUUID())
    expect(refused.status, JSON.stringify(refused.body)).toBe(403)
    expect(await products()).toBe(before)
  })

  it('a database outage fails closed: issuance and consumption answer « unavailable » and change nothing; after recovery the same nonce is valid once', async () => {
    const binding = digest()
    const issued = await issueDatabaseNonce(db, ids(owner), binding)
    const nonce = (issued as { nonce: string }).nonce
    const port = fx.forwarder.port
    await fx.forwarder.close()
    try {
      expect(await issueDatabaseNonce(db, ids(owner), digest())).toEqual({ kind: 'unavailable' })
      expect(await consumeDatabaseNonce(db, ids(owner), nonce, binding)).toBe('unavailable')
    } finally { fx.forwarder = await startForwarder(fx.backend, port) }
    expect(await consumeDatabaseNonce(db, ids(owner), nonce, binding)).toBe('valid')
    expect(await consumeDatabaseNonce(db, ids(owner), nonce, binding)).toBe('invalid')
  })
})

describe('the shared draft nonce: privileges', () => {
  it('no runtime login reaches the table (42501 on read, write and delete); the storefront cannot call either function; PUBLIC holds nothing; the functions are djs_v3_authority\'s SECURITY DEFINER functions with the pinned search_path; the installer keeps ADMIN-only memberships', async () => {
    const storefront = await open('djs_v3_storefront', fx.passwords.storefront)
    try {
      // The storefront login is read-only by default (25006 before any privilege check); the privileges themselves are
      // tested with that default turned off, as a holder of its credential could.
      expect(await sqlCode(storefront.query('DELETE FROM public.djs_v3_draft_nonces')), 'read-only by default').toBe('25006')
      await storefront.query('SET default_transaction_read_only = off')
      for (const [label, c] of [['manager', manager], ['storefront', storefront]] as const) {
        expect(await sqlCode(c.query('SELECT count(*) FROM public.djs_v3_draft_nonces')), `${label} select`).toBe('42501')
        expect(await sqlCode(c.query("INSERT INTO public.djs_v3_draft_nonces VALUES (repeat('a', 64), 1, 'abcdefgh', repeat('b', 64), now(), now() + interval '30 seconds')")), `${label} insert`).toBe('42501')
        expect(await sqlCode(c.query('DELETE FROM public.djs_v3_draft_nonces')), `${label} delete`).toBe('42501')
      }
      expect(await sqlCode(storefront.query(NONCE_ISSUE_SQL, [owner.ownerId, owner.sessionId, digest(), digest()])), 'storefront issue').toBe('42501')
      expect(await sqlCode(storefront.query(NONCE_CONSUME_SQL, [owner.ownerId, owner.sessionId, digest(), digest()])), 'storefront consume').toBe('42501')
    } finally { await storefront.end() }
    expect(await rows(`SELECT r.rolname, p.privilege FROM (VALUES ('djs_v3_manager'), ('djs_v3_storefront'), ('public')) r(rolname)
      CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(privilege)
      WHERE pg_catalog.has_table_privilege(r.rolname, 'public.djs_v3_draft_nonces', p.privilege)`)).toEqual([])
    expect(await rows(`SELECT f.proname::text AS name, pg_catalog.pg_get_userbyid(f.proowner)::text AS owner, f.prosecdef AS definer, f.proconfig AS config,
        pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE') AS manager, pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE') AS storefront,
        pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE') AS public
      FROM pg_catalog.pg_proc f WHERE f.proname IN ('djs_v3_nonce_issue', 'djs_v3_nonce_consume') ORDER BY 1`)).toEqual([
      { name: 'djs_v3_nonce_consume', owner: 'djs_v3_authority', definer: true, config: ['search_path=pg_catalog, pg_temp'], manager: true, storefront: false, public: false },
      { name: 'djs_v3_nonce_issue', owner: 'djs_v3_authority', definer: true, config: ['search_path=pg_catalog, pg_temp'], manager: true, storefront: false, public: false },
    ])
    const c = await asInstaller()
    try { expect((await installerMemberships(c)).every((m) => m.admin && !m.set && !m.inherit)).toBe(true) } finally { await c.end() }
  })
})
