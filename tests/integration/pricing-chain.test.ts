// The multi-currency pricing chain on a disposable PostgreSQL 16 or 17 server of its own (scripts/test-integration.ts,
// which sets DJS_V3_FRESH_SERVER_VERIFIED=1). What it proves:
// - a fresh install (migrations, profile 00–19) whose verifier passes, with the live pins equal to 090's and the
//   contract's offline values (printed on a mismatch);
// - the pricing role and its privileges; the four writers under bound single-use holds; the L-1 demonstration,
//   labelled, never counted as a protection;
// - gold quotes in a stated currency; engine v1 exactly as before on the fully migrated schema (USD store); engine v2
//   rows built with the pure v2 engine and inserted directly, with the stale reasons at approval, activation and
//   publication;
// - lock order (no 40P01), `down` refused with v2 data or file 19, failure inside the migration, file 19 appended to a
//   0–18 ledger;
// - a positive v2 basis acknowledgement (a below-basis vector with k > 1), DG007 (isolation and read-only), the session
//   and owner rate limits, and an inactive owner.
// Every fixture is fictional (demonstration references `DEMO-…`, .invalid). Nothing here reaches a developer or hosted
// database.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { assertDisposableTestDatabase, testDatabaseSettings } from '@/cms/test-database'
import { BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION } from '@/components/manager/calculated-price-review-contract'
import { calculationDigestTextV2, evidenceOfV2, previewOfV2, type DraftBindingsV2 } from '@/domain/calculated-price-draft-v2'
import { calculatePriceV2, type CalculatedPriceV2, type PricingInputV2 } from '@/domain/calculated-pricing-v2'
import { REGISTRY_CURRENCY_CODES } from '@/domain/currency-registry'
import { migrations } from '@/migrations'
import * as s3b from '@/migrations/20261130_120000_r29_s3b_pricing_chain'
import { migrationDatabase, runMigrations } from '@/server/db/migrations'
import { HOMEPAGE_FILE, PUBLIC_COLLECTIONS_FILE, R29_FILE, V3_PROFILE_ROLES } from '../../database/v3/profile-manifest'
import { readPrivateEnvFile } from '../../database/v3/credentials'
import { applyV3File, installerMemberships, readV3Profile, upgradeV3Profile } from '../../database/v3/install'
import { installV3Local, localTarget, runtimeCredentialsFile } from '../../database/v3/local'
import { formatV3Report, readV2Pins, readV3Contract, verifyV3Database, type V3Report } from '../../database/v3/verify'
import { createFirstOwner } from '../../scripts/bootstrap-owner'

const ROOT = process.cwd()
const INSTALLER = 'djs_r29s3b_installer'
const DATABASE = 'djs_v3_r29s3b_it'
const STEPS = 'djs_v3_r29s3b_steps'
const BEFORE = 'djs_v3_r29s3b_before'
const OWNER_EMAIL = 'owner@r29-s3b.invalid'
const secret = () => randomBytes(18).toString('hex') // hex only: safe inside a quoted literal
const installerPassword = secret()
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

const WRITERS = {
  create: 'public.djs_r29_profile_create(integer,text,uuid,text,text)',
  deactivate: 'public.djs_r29_profile_deactivate(integer,text,uuid,integer)',
  rate: 'public.djs_r29_rate_set(integer,text,uuid,integer,text,text,text,integer,integer)',
  rules: 'public.djs_r29_store_rules_set(integer,text,uuid,jsonb,integer,integer)',
} as const
const HOLD_FN = 'public.djs_r29_pricing_hold(integer,boolean,integer,integer,integer)'
const S3B_FUNCTIONS = [...Object.values(WRITERS), HOLD_FN, 'public.djs_grant_kind(text)', 'public.djs_v3_authority_hold(integer,text,text,uuid,integer,text,jsonb)',
  'public.djs_product_activate_calculated_price(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text,text,text,numeric,numeric,numeric,text,text,text,text)',
  ...Object.keys(s3b.NEW_BODIES).map((fn) => `public.${fn}()`)]

let serverUri: string | undefined
const server = () => new URL(serverUri || (serverUri = testDatabaseSettings().raw))
const uriFor = (user: string, password: string, database: string) => {
  const u = server()
  u.username = user
  u.password = password
  u.pathname = `/${database}`
  return u.toString()
}
const open = async (uri: string) => { const c = new Client({ connectionString: uri }); c.on('error', () => undefined); await c.connect(); return c }
const asInstaller = (database = DATABASE) => open(uriFor(INSTALLER, installerPassword, database))

/** A refused statement: SQLSTATE and, when PostgreSQL names one, the constraint; 'none' when it was not refused. */
async function refusal(client: Client, sql: string, params: unknown[] = []): Promise<string> {
  await client.query('SAVEPOINT r29_refusal')
  try {
    await client.query(sql, params)
    await client.query('RELEASE SAVEPOINT r29_refusal')
    return 'none'
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT r29_refusal')
    const err = e as { code?: string; constraint?: string }
    return err.constraint ? `${err.code} ${err.constraint}` : String(err.code)
  }
}
async function rolledBack<T>(client: Client, body: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try { return await body() } finally { await client.query('ROLLBACK') }
}
/** Committed, or rolled back when the body fails, so one failing test never leaves the connection aborted. */
async function committed<T>(client: Client, body: () => Promise<T>): Promise<T> {
  await client.query('BEGIN')
  try {
    const value = await body()
    await client.query('COMMIT')
    return value
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}
async function blocked(observer: Client, pid: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await observer.query('SELECT pg_catalog.cardinality(pg_catalog.pg_blocking_pids($1)) > 0 AS b', [pid])).rows[0].b) return
    await sleep(25)
  }
  throw new Error(`backend ${pid} never waited for a lock`)
}
const pidOf = async (c: Client) => (await c.query('SELECT pg_catalog.pg_backend_pid() AS p')).rows[0].p as number

let home: string
let ownerId: number
let installer: Client
let observer: Client
let manager: Client
let managerPassword: string
const sessions: Array<{ id: string; createdAt: string }> = []

/** Live pg_get_functiondef sha256 of `signatures` (printed when the install's verifier refuses). */
async function livePins(c: Client, signatures: readonly string[]): Promise<Record<string, string>> {
  const rows = (await c.query(`SELECT 'public.' || p.oid::pg_catalog.regprocedure::pg_catalog.text AS s,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.pg_get_functiondef(p.oid), 'UTF8')), 'hex') AS h
    FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::pg_catalog.regnamespace`)).rows as Array<{ s: string; h: string }>
  return Object.fromEntries(rows.filter((r) => signatures.includes(r.s)).map((r) => [r.s, r.h]))
}

/** As the installer, with djs_product_editor's privileges for this transaction only (the activation and publication guards' invoker). */
const asEditor = async (c: Client) => { await c.query('GRANT djs_product_editor TO CURRENT_USER WITH INHERIT TRUE GRANTED BY CURRENT_USER') }

/** The bound pricing hold, taken as the Manager for owner and session `s` (default: the first session). */
async function hold(c: Client, audience: string, target: number | null, request: unknown, s = 0, operation: string = randomUUID()): Promise<string> {
  await c.query('SELECT public.djs_v3_authority_hold($1, $2, $3, $4, $5, NULL, $6::jsonb)', [ownerId, sessions[s].id, audience, operation, target, JSON.stringify(request)])
  return operation
}

/** Committed: a profile, with a hold and its writer, as the Manager. */
async function createProfile(kind: string, label: string): Promise<number> {
  await manager.query('BEGIN')
  try {
    const op = await hold(manager, 'pricing.createRateProfile', null, { kind, label })
    const id = (await manager.query(`SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5) AS id`, [ownerId, sessions[0].id, op, kind, label])).rows[0].id as number
    await manager.query('COMMIT')
    return id
  } catch (error) { await manager.query('ROLLBACK'); throw error }
}
/** Committed: the next rate of (profile, base, quote), as the Manager. */
async function setRate(profile: number, base: string, quote: string, rate: string): Promise<number> {
  const head = (await installer.query('SELECT id, revision FROM public.exchange_rates WHERE profile_id = $1 AND base_currency = $2 AND quote_currency = $3 AND superseded_at IS NULL',
    [profile, base, quote])).rows[0] as { id: number; revision: number } | undefined
  await manager.query('BEGIN')
  try {
    const request = { profile, base, quote, rate, expectedActive: head?.id ?? null, expectedRevision: head?.revision ?? null }
    const op = await hold(manager, 'pricing.setExchangeRate', profile, request)
    const id = (await manager.query('SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id',
      [ownerId, sessions[0].id, op, profile, base, quote, rate, request.expectedActive, request.expectedRevision])).rows[0].id as number
    await manager.query('COMMIT')
    return id
  } catch (error) { await manager.query('ROLLBACK'); throw error }
}
/** Committed: a store-rules revision, as the Manager. */
async function setRules(increments: Record<string, number>): Promise<number> {
  const head = (await installer.query('SELECT id, revision FROM public.store_pricing_rule_revisions WHERE superseded_at IS NULL')).rows[0] as { id: number; revision: number } | undefined
  await manager.query('BEGIN')
  try {
    const request = { increments, expectedActive: head?.id ?? null, expectedRevision: head?.revision ?? null }
    const op = await hold(manager, 'pricing.setStoreRules', null, request)
    const id = (await manager.query('SELECT public.djs_r29_store_rules_set($1, $2, $3, $4::jsonb, $5, $6) AS id',
      [ownerId, sessions[0].id, op, JSON.stringify(increments), request.expectedActive, request.expectedRevision])).rows[0].id as number
    await manager.query('COMMIT')
    return id
  } catch (error) { await manager.query('ROLLBACK'); throw error }
}

function priced(input: PricingInputV2): CalculatedPriceV2 {
  const result = calculatePriceV2(input)
  if (!result.ok) throw new Error(JSON.stringify(result.errors))
  return result.value
}

type V2Draft = { product: number; quote: { id: number; revision: number; amount: string; currency: string }; profile?: { id: number; kind: string; label: string }
  rate?: { id: number; revision: number; rate: string; base: string }; rules?: { id: number; revision: number; k: number }; selling: string; mode: 'direct' | 'converted'
  /** The pricing inputs a case needs instead of the defaults below (the below-basis vector). */
  pricing?: Partial<Pick<PricingInputV2, 'netWeightGrams' | 'making' | 'method' | 'tax'>> }

/** The row of a v2 draft, built with the pure v2 engine, its digest over the bindings and the calculation. */
function v2DraftRow(d: V2Draft) {
  const input: PricingInputV2 = {
    sellingCurrency: d.selling, karat: 18, netWeightGrams: '2',
    gold: d.mode === 'direct' ? { mode: 'direct', quote: { karat: 18, currency: d.quote.currency, amountPerGram: d.quote.amount } }
      : { mode: 'converted', quote: { karat: 18, currency: d.quote.currency, amountPerGram: d.quote.amount }, rate: { base: d.rate!.base, quote: d.selling, rate: d.rate!.rate } },
    making: { kind: 'fixed', amount: '1000' }, charges: [],
    method: { kind: 'cost_plus', markupPercent: '20' }, tax: { mode: 'exclusive', ratePercent: '19' }, increment: d.rules?.k ?? 1,
    ...d.pricing,
  }
  const price = priced(input)
  const bindings: DraftBindingsV2 = {
    quote: { quoteId: d.quote.id, karat: 18, currency: d.quote.currency as never, revision: d.quote.revision, amountPerGram: price.input.gold.quote.amountPerGram },
    profile: d.mode === 'direct' ? null : { profileId: d.profile!.id, kind: d.profile!.kind as never, label: d.profile!.label },
    rateEntry: d.mode === 'direct' ? null : { rateEntryId: d.rate!.id, revision: d.rate!.revision, base: d.rate!.base as never, quote: d.selling as never, rate: d.rate!.rate, direction: 'reference_to_selling' },
    storeRules: d.rules ? { kind: 'revision', revisionId: d.rules.id, revision: d.rules.revision, increment: d.rules.k } : { kind: 'none', increment: 1 },
  }
  const preview = previewOfV2(price)
  return {
    price, input,
    values: {
      product_id: d.product, revision: 1, karat: '18', pricing_currency: d.selling, gold_quote_id: d.quote.id, quote_revision: d.quote.revision,
      inputs: JSON.stringify(input), canonical_inputs: JSON.stringify(price.input), evidence: JSON.stringify(evidenceOfV2(price)),
      net_minor: preview.netMinor, tax_minor: preview.taxMinor, gross_minor: preview.grossMinor, below_valuation_basis: preview.belowValuationBasis,
      legal_tax_rule: 'unsupported', calculation_digest: sha256(calculationDigestTextV2(bindings, price)), created_by_id: ownerId,
      pricing_engine: s3b.R29_ENGINE, gold_mode: d.mode, quote_currency: d.quote.currency, quote_amount_per_gram: price.input.gold.quote.amountPerGram,
      profile_id: d.profile?.id ?? null, profile_kind: d.profile?.kind ?? null, profile_label: d.profile?.label ?? null,
      rate_entry_id: d.rate?.id ?? null, rate_entry_revision: d.rate?.revision ?? null, rate_base: d.rate?.base ?? null, rate_quote: d.mode === 'direct' ? null : d.selling,
      rate: d.rate?.rate ?? null, store_rules_id: d.rules?.id ?? null, store_rules_revision: d.rules?.revision ?? null, store_rules_increment: d.rules?.k ?? 1,
    } as Record<string, unknown>,
  }
}
const insertRow = async (c: Client, table: string, values: Record<string, unknown>) => {
  const columns = Object.keys(values)
  return (await c.query(`INSERT INTO public.${table} (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(values))).rows[0].id as number
}
const BINDINGS = ['pricing_engine', 'gold_mode', 'quote_currency', 'quote_amount_per_gram', 'profile_id', 'profile_kind', 'profile_label', 'rate_entry_id', 'rate_entry_revision',
  'rate_base', 'rate_quote', 'rate', 'store_rules_id', 'store_rules_revision', 'store_rules_increment'] as const

/** One making review (line 0, no charge) of the draft's current revision. */
async function overlapReview(c: Client, product: number, draft: number): Promise<number> {
  const d = (await c.query('SELECT revision, calculation_digest FROM public.calculated_price_drafts WHERE id = $1', [draft])).rows[0]
  return insertRow(c, 'calculated_price_overlap_reviews', { product_id: product, draft_id: draft, draft_revision: d.revision, calculation_digest: d.calculation_digest,
    line: 0, identity_key: 'making', making_scope: 'none', making_included_keys: '[]', evidence_reference: 'DEMO fictional', reason: 'Fictional reason', reviewed_by_id: ownerId })
}

/** The approval copying the draft, through session `s`, with its making review: `existingReview`, made before a change
 *  (the review's own guard checks freshness too), or a new one. A below-basis draft names its basis
 *  acknowledgement. */
async function approve(c: Client, product: number, draft: number, s = 0, acknowledgement: number | null = null, existingReview: number | null = null): Promise<number> {
  const d = (await c.query('SELECT * FROM public.calculated_price_drafts WHERE id = $1', [draft])).rows[0]
  const review = existingReview ?? await overlapReview(c, product, draft)
  const p = (await c.query('SELECT _status::text AS status, pricing_method::text AS method, price_minor, custom_price_minor, calculated_price_minor, currency::text AS currency FROM public.jewelry_products WHERE id = $1', [product])).rows[0]
  const values: Record<string, unknown> = { product_id: product, draft_id: draft, draft_revision: d.revision, calculation_digest: d.calculation_digest, gold_quote_id: d.gold_quote_id,
    quote_karat: d.karat, quote_revision: d.quote_revision, quote_usd_per_gram: d.quote_usd_per_gram, pricing_currency: d.pricing_currency, net_minor: d.net_minor,
    tax_minor: d.tax_minor, gross_minor: d.gross_minor, tax_mode: d.canonical_inputs.tax.mode, tax_rate_percent: d.canonical_inputs.tax.ratePercent, stated_jurisdiction: 'FR',
    legal_tax_rule: 'unsupported', below_valuation_basis: d.below_valuation_basis, basis_acknowledgement_id: acknowledgement, overlap_review_ids: JSON.stringify([review]),
    selling_status: p.status, selling_pricing_method: p.method, selling_price_minor: p.price_minor, selling_custom_price_minor: p.custom_price_minor,
    selling_calculated_price_minor: p.calculated_price_minor, selling_currency: p.currency, statement_version: 'calculated-approval-v2', statement_digest: sha256(`statement ${draft}`),
    auth_session_ref: sha256(sessions[s].id), auth_signed_in_at: sessions[s].createdAt, approved_by_id: ownerId }
  for (const column of BINDINGS) values[column] = d[column]
  return insertRow(c, 'calculated_price_approvals', values)
}
/** The activation of `approval` through session `s` (never the approving one), as djs_product_editor would write it. */
async function activate(c: Client, product: number, approval: number, s = 1): Promise<number> {
  const a = (await c.query('SELECT gross_minor, pricing_currency, pricing_engine FROM public.calculated_price_approvals WHERE id = $1', [approval])).rows[0]
  return insertRow(c, 'calculated_price_activations', { product_id: product, approval_id: approval, amount_basis: 'gross', amount_minor: a.gross_minor, pricing_currency: a.pricing_currency,
    statement_version: 'calculated-activation-v1', statement_digest: sha256(`activation ${approval}`), auth_session_ref: sha256(sessions[s].id), auth_signed_in_at: sessions[s].createdAt,
    activated_by_id: ownerId, pricing_engine: a.pricing_engine })
}
const publish = (c: Client, product: number, activation: number, amount: string, currency: string) => c.query(
  `UPDATE public.jewelry_products SET _status = 'published', pricing_method = 'calculated', calculated_price_minor = $2, calculated_activation_id = $3, currency = $4 WHERE id = $1`,
  [product, amount, activation, currency])

beforeAll(async () => {
  expect(process.env.DJS_V3_FRESH_SERVER_VERIFIED, 'run on a new server of its own (the S3 wrapper)').toBe('1')
  await assertDisposableTestDatabase()
  const superuser = await open(testDatabaseSettings().raw)
  try {
    expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[]) OR rolname = $2', [[...V3_PROFILE_ROLES], INSTALLER])).rows[0].n, 'no V3 role before the test').toBe(0)
    const version = Number((await superuser.query("SELECT pg_catalog.current_setting('server_version_num') AS v")).rows[0].v)
    expect(version >= 160000 && version < 180000, String(version)).toBe(true)
    await superuser.query(`CREATE ROLE ${INSTALLER} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${installerPassword}'`)
    for (const db of [DATABASE, STEPS, BEFORE]) await superuser.query(`CREATE DATABASE ${db} OWNER ${INSTALLER}`)
  } finally { await superuser.end() }
  home = mkdtempSync(path.join(os.tmpdir(), 'djs-r29s3b-it-'))
  try {
    expect((await installV3Local(localTarget(uriFor(INSTALLER, installerPassword, DATABASE), DATABASE), { root: ROOT, home })).state).toBe('installed')
  } catch (error) {
    const probe = await asInstaller()
    let pins: Record<string, string> = {}
    try { pins = await livePins(probe, S3B_FUNCTIONS) } finally { await probe.end() }
    const report = (error as { report?: V3Report }).report
    throw new Error(`the pricing-chain fresh install failed: ${error instanceof Error ? error.message : String(error)}\n${report ? formatV3Report(report).join('\n') : ''}\nlive S3b pins: ${JSON.stringify(pins, null, 2)}`)
  }
  installer = await asInstaller()
  observer = await asInstaller()
  expect(await createFirstOwner(installer, OWNER_EMAIL, secret())).toBe(true)
  ownerId = (await installer.query('SELECT id FROM public.users WHERE email = $1', [OWNER_EMAIL])).rows[0].id as number
  // One approval and one activation per session (the calculated-pricing rule): sessions 0–2 for holds and rolled-back
  // work; 3 and 4 for the published-price test's committed approval and activation; 5 and 6 for the profile
  // deactivation test's.
  for (let i = 0; i < 7; i++) {
    const id = randomUUID()
    const row = (await installer.query("INSERT INTO public.users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES ($1, $2, $3, date_trunc('milliseconds', now()), now() + interval '1 hour') RETURNING created_at", [i + 1, ownerId, id])).rows[0]
    sessions.push({ id, createdAt: (row.created_at as Date).toISOString() })
  }
  managerPassword = readPrivateEnvFile(runtimeCredentialsFile(home, DATABASE), ['DJS_V3_MANAGER_PASSWORD', 'DJS_V3_STOREFRONT_PASSWORD'], 'test')!.DJS_V3_MANAGER_PASSWORD
  manager = await open(uriFor('djs_v3_manager', managerPassword, DATABASE))
}, 300_000)

afterAll(async () => {
  for (const c of [installer, observer, manager]) await c?.end().catch(() => undefined)
  if (home) rmSync(home, { recursive: true, force: true })
})

describe('fresh install: migrations, profile 00–19, the whole V3 verifier', () => {
  it('installs with the real installer; the verifier passes; the live pins equal 090\'s and the contract\'s offline values', async () => {
    const report = await verifyV3Database(installer, { root: ROOT, database: DATABASE })
    expect(report.ok, formatV3Report(report).join('\n')).toBe(true)
    const contract = readV3Contract(ROOT)
    const v2 = readV2Pins(ROOT)
    const expected = Object.fromEntries(S3B_FUNCTIONS.map((f) => [f, contract.functions[f]?.sha256 ?? v2.get(f)?.sha256]))
    expect(await livePins(installer, S3B_FUNCTIONS)).toEqual(expected)
    // File 20 (the homepage builder) follows file 19; file 21 (public collections) follows it.
    const ledger = (await installer.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows
    expect([ledger[19], ledger[20], ledger.at(-1)]).toEqual([{ position: 19, file: R29_FILE }, { position: 20, file: HOMEPAGE_FILE }, { position: 21, file: PUBLIC_COLLECTIONS_FILE }])
  })

  it('on the installed schema: the enum and every CHECK list equal the registry', async () => {
    const values = (await installer.query("SELECT e.enumlabel AS v FROM pg_catalog.pg_enum e WHERE e.enumtypid = 'public.enum_store_currency_currency'::pg_catalog.regtype")).rows.map((r) => r.v as string)
    expect(values.sort()).toEqual([...REGISTRY_CURRENCY_CODES].sort())
    const defs = (await installer.query("SELECT pg_catalog.pg_get_constraintdef(c.oid) AS d FROM pg_catalog.pg_constraint c WHERE c.conname LIKE '%r29_check'")).rows.map((r) => r.d as string)
    expect(defs).toHaveLength(4)
    for (const d of defs.filter((x) => x.includes("'EUR'"))) for (const code of REGISTRY_CURRENCY_CODES) expect(d).toContain(`'${code}'`)
  })
})

describe('the pricing role, its grants, and who may execute what', () => {
  it('djs_runtime_pricing is a NOLOGIN owner; PUBLIC and the storefront execute nothing; the Manager the five; djs_product_editor the hold only', async () => {
    expect((await installer.query("SELECT rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = 'djs_runtime_pricing'")).rows[0])
      .toEqual({ rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false })
    for (const f of [...Object.values(WRITERS), HOLD_FN]) {
      const r = (await installer.query(`SELECT pg_catalog.has_function_privilege('public', $1, 'EXECUTE') AS p, pg_catalog.has_function_privilege('djs_v3_storefront', $1, 'EXECUTE') AS s,
        pg_catalog.has_function_privilege('djs_v3_manager', $1, 'EXECUTE') AS m, pg_catalog.has_function_privilege('djs_product_editor', $1, 'EXECUTE') AS e,
        (SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'] AND pg_catalog.pg_get_userbyid(p.proowner) = 'djs_runtime_pricing' FROM pg_proc p WHERE p.oid = $1::regprocedure) AS definer`, [f])).rows[0]
      expect({ f, ...r }).toEqual({ f, p: false, s: false, m: true, e: f === HOLD_FN, definer: true })
    }
  })

  it('no login writes the reference tables directly; the storefront cannot call a writer', async () => {
    for (const sql of ["INSERT INTO public.exchange_rate_profiles (kind, label, created_by_id) VALUES ('official', 'DEMO direct', 1)",
      'UPDATE public.exchange_rates SET superseded_at = now()', 'DELETE FROM public.store_pricing_rule_revisions', 'TRUNCATE public.exchange_rate_profiles']) {
      expect(await rolledBack(manager, () => refusal(manager, sql)), sql).toBe('42501')
    }
    const storefront = await open(uriFor('djs_v3_storefront', readPrivateEnvFile(runtimeCredentialsFile(home, DATABASE), ['DJS_V3_STOREFRONT_PASSWORD'], 'test')!.DJS_V3_STOREFRONT_PASSWORD, DATABASE))
    try {
      expect(await rolledBack(storefront, () => refusal(storefront, `SELECT public.djs_r29_profile_create(1, 'xxxxxxxx', gen_random_uuid(), 'official', 'x')`))).toMatch(/^(42501|25006)$/)
    } finally { await storefront.end() }
    // search_path: the Manager holds no TEMPORARY, so no temporary object can shadow a relation; the definers pin it anyway.
    expect((await installer.query("SELECT pg_catalog.has_database_privilege('djs_v3_manager', current_database(), 'TEMPORARY') AS t")).rows[0].t).toBe(false)
  })
})

describe('the four writers under bound, single-use holds', () => {
  it('without a hold, refused DR002, nothing written', async () => {
    await rolledBack(manager, async () => {
      expect(await refusal(manager, "SELECT public.djs_r29_profile_create($1, $2, gen_random_uuid(), 'official', 'DEMO sans hold')", [ownerId, sessions[0].id])).toBe('DR002')
    })
  })

  it('a runtime hold, a product hold, a calculated-activation hold or another pricing kind is refused', async () => {
    const request = { kind: 'official', label: 'DEMO mauvais type' }
    const cases: Array<[string, number | null, unknown, string | null]> = [
      ['runtime', null, {}, null], ['product.createDraft', null, request, null],
      ['pricing.setStoreRules', null, request, null], ['pricing.deactivateRateProfile', 1, request, null],
    ]
    for (const [audience, target, req] of cases) {
      await rolledBack(manager, async () => {
        const op = audience === 'runtime' ? (await manager.query('SELECT public.djs_runtime_authority_hold($1, $2)', [ownerId, sessions[0].id]), randomUUID()) : await hold(manager, audience, target, req)
        expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'official', request.label]), audience).toBe('DR002')
      })
    }
  })

  it('a hold for request A, the writer called with request B, one field at a time; owner, session and operation mismatches too', async () => {
    const profile = await createProfile('supplier', 'DEMO Fournisseur N3')
    const base = { profile, base: 'EUR', quote: 'DZD', rate: '150.0000000000', expectedActive: null, expectedRevision: null }
    const variants: Array<[string, unknown[]]> = [
      ['rate', [profile, 'EUR', 'DZD', '151.0000000000', null, null]], ['base', [profile, 'USD', 'DZD', '150.0000000000', null, null]],
      ['quote', [profile, 'EUR', 'AED', '150.0000000000', null, null]],
    ]
    for (const [field, args] of variants) {
      await rolledBack(manager, async () => {
        const op = await hold(manager, 'pricing.setExchangeRate', profile, base)
        expect(await refusal(manager, 'SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[0].id, op, ...args]), field).toBe('DR002')
      })
    }
    await rolledBack(manager, async () => {
      const op = await hold(manager, 'pricing.setExchangeRate', profile, base)
      expect(await refusal(manager, 'SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[1].id, op, profile, 'EUR', 'DZD', '150.0000000000', null, null]), 'session').toBe('DR002')
      expect(await refusal(manager, 'SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[0].id, randomUUID(), profile, 'EUR', 'DZD', '150.0000000000', null, null]), 'operation').toBe('DR002')
    })
  })

  it('replay: a second call in one transaction; a committed hold reused; another transaction\'s hold', async () => {
    const label = 'DEMO Rejeu'
    await rolledBack(manager, async () => {
      const op = await hold(manager, 'pricing.createRateProfile', null, { kind: 'market', label })
      expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'market', label])).toBe('none')
      expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'market', label])).toBe('DR002')
    })
    const other = await open(uriFor('djs_v3_manager', managerPassword, DATABASE))
    try {
      await other.query('BEGIN')
      const op = await hold(other, 'pricing.createRateProfile', null, { kind: 'market', label })
      await rolledBack(manager, async () => {
        expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'market', label]), 'another transaction').toBe('DR002')
      })
      await other.query('COMMIT')
      await rolledBack(manager, async () => {
        expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'market', label]), 'committed earlier').toBe('DR002')
      })
    } finally { await other.end() }
  })

  it('revoked: revoked_at set, the gate closed, the session expired, the owner inactive', async () => {
    const label = 'DEMO Révoqué'
    // revoked_at: V3 sets it nowhere; the installer, owner of the holds table, sets it inside the caller's own
    // transaction, as the Manager for that transaction only (its ADMIN membership), so the hold is this transaction's.
    await rolledBack(installer, async () => {
      await installer.query('GRANT djs_v3_manager TO CURRENT_USER WITH INHERIT TRUE GRANTED BY CURRENT_USER')
      const op = await hold(installer, 'pricing.createRateProfile', null, { kind: 'custom', label })
      await installer.query('UPDATE public.djs_v3_holds SET revoked_at = now() WHERE operation_id = $1', [op])
      expect(await refusal(installer, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'custom', label])).toBe('DR002')
    })
    for (const [what, close, reopen, code] of [
      ['gate', 'UPDATE public.djs_v3_write_gate SET open = false', 'UPDATE public.djs_v3_write_gate SET open = true', 'DG007'],
      ['session', `UPDATE public.users_sessions SET expires_at = now() - interval '1 second' WHERE id = '${sessions[2].id}'`, `UPDATE public.users_sessions SET expires_at = now() + interval '1 hour' WHERE id = '${sessions[2].id}'`, 'DG002'],
      // The owner inactive: the hold reads the owner `role = 'owner' AND active` FOR SHARE, else DG002.
      ['owner inactive', `UPDATE public.users SET active = false WHERE id = ${ownerId}`, `UPDATE public.users SET active = true WHERE id = ${ownerId}`, 'DG002'],
    ] as const) {
      await installer.query(close)
      try {
        await rolledBack(manager, async () => {
          expect(await refusal(manager, 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, NULL, NULL, $5::jsonb)', [ownerId, sessions[2].id, 'pricing.createRateProfile', randomUUID(), JSON.stringify({ kind: 'custom', label })]), what).toBe(code)
        })
      } finally { await installer.query(reopen) }
    }
    // The owner active again: the same hold is accepted (the refusals above were the owner's, the gate's and the session's).
    await rolledBack(manager, async () => {
      expect(await refusal(manager, 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, NULL, NULL, $5::jsonb)', [ownerId, sessions[2].id, 'pricing.createRateProfile', randomUUID(), JSON.stringify({ kind: 'custom', label })]), 'reopened').toBe('none')
    })
  })

  it('DG007 · a hold outside a READ COMMITTED read-write transaction is refused: REPEATABLE READ, SERIALIZABLE, READ ONLY', async () => {
    const request = JSON.stringify({ kind: 'custom', label: 'DEMO DG007' })
    for (const mode of ['ISOLATION LEVEL REPEATABLE READ', 'ISOLATION LEVEL SERIALIZABLE', 'READ ONLY', 'ISOLATION LEVEL SERIALIZABLE READ ONLY'] as const) {
      await manager.query(`BEGIN ${mode}`)
      try {
        expect(await refusal(manager, 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, NULL, NULL, $5::jsonb)', [ownerId, sessions[0].id, 'pricing.createRateProfile', randomUUID(), request]), mode).toBe('DG007')
      } finally { await manager.query('ROLLBACK') }
    }
    // The default, READ COMMITTED read-write: accepted.
    await rolledBack(manager, async () => {
      expect(await refusal(manager, 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, NULL, NULL, $5::jsonb)', [ownerId, sessions[0].id, 'pricing.createRateProfile', randomUUID(), request]), 'read committed').toBe('none')
    })
  })

  it('rate limits: the 61st hold of a session and the 301st of an owner within 60 s are refused DG008; older holds do not count', async () => {
    // Each case runs in one transaction of the installer (the holds table's owner), rolled back at its end, so nothing
    // persists and no other case of this file is throttled. In it: a second fictional owner and its own live session, so
    // the counts are exactly the earlier holds recorded here (not the holds this file commits elsewhere for the first
    // owner); those earlier holds, recorded directly, with consumed_xact values far above any real transaction id of this
    // new server; then a real hold through djs_v3_authority_hold, as the Manager for that transaction only (the method
    // of the revoked-hold test).
    const fingerprint = `sql1:sha256:${'0'.repeat(64)}`
    const cases: Array<[string, number, 'session' | 'owner', string, string]> = [
      ['59 holds of the session: the 60th is accepted', 59, 'session', '0 seconds', 'none'],
      ['60 holds of the session: the 61st is refused', 60, 'session', '0 seconds', 'DG008'],
      ['60 holds of the session, older than 60 s: accepted', 60, 'session', '61 seconds', 'none'],
      ['299 holds of the owner, other sessions: the 300th is accepted', 299, 'owner', '0 seconds', 'none'],
      ['300 holds of the owner, other sessions: the 301st is refused', 300, 'owner', '0 seconds', 'DG008'],
    ]
    for (const [what, count, scope, age, expected] of cases) {
      await rolledBack(installer, async () => {
        const owner = (await installer.query("INSERT INTO public.users (email, role, active, login_attempts) VALUES ('n8-owner@r29-s3b.invalid', 'owner', true, 0) RETURNING id")).rows[0].id as number
        const session = randomUUID()
        await installer.query("INSERT INTO public.users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES (1, $1, $2, now(), now() + interval '1 hour')", [owner, session])
        await installer.query(
          `INSERT INTO public.djs_v3_holds (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, request_fingerprint, taken_at)
           SELECT ((9000000000000000 + i)::pg_catalog.text)::pg_catalog.xid8, 'pricing.createRateProfile'::pg_catalog.text, 'rate-profile-create'::pg_catalog.text,
                  $1::pg_catalog.int4, CASE WHEN $2::pg_catalog.bool THEN $3::pg_catalog.text ELSE 'demo-n8-' || pg_catalog.lpad(i::pg_catalog.text, 4, '0') END,
                  gen_random_uuid(), $4::pg_catalog.text, pg_catalog.clock_timestamp() - $5::pg_catalog.interval
           FROM pg_catalog.generate_series(1, $6::pg_catalog.int4) AS i`, [owner, scope === 'session', session, fingerprint, age, count])
        await installer.query('GRANT djs_v3_manager TO CURRENT_USER WITH INHERIT TRUE GRANTED BY CURRENT_USER')
        expect(await refusal(installer, 'SELECT public.djs_v3_authority_hold($1, $2, $3, $4, NULL, NULL, $5::jsonb)',
          [owner, session, 'pricing.createRateProfile', randomUUID(), JSON.stringify({ kind: 'custom', label: 'DEMO N8' })]), what).toBe(expected)
      })
    }
  })

  it('L-1, the known limitation (labelled, never counted as a protection): the Manager credential names a live session and writes', async () => {
    // docs/security.md L-1: a hold proves a live owner session, not the owner's browser. Extended to the four pricing
    // operations, on disposable test databases only.
    await rolledBack(manager, async () => {
      const session = (await manager.query('SELECT id FROM public.users_sessions WHERE _parent_id = $1 AND expires_at > now() LIMIT 1', [ownerId])).rows[0].id as string
      const op = randomUUID()
      await manager.query("SELECT public.djs_v3_authority_hold($1, $2, 'pricing.createRateProfile', $3, NULL, NULL, $4::jsonb)", [ownerId, session, op, JSON.stringify({ kind: 'official', label: 'DEMO L-1' })])
      expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, session, op, 'official', 'DEMO L-1']), 'L-1 (accepted limitation)').toBe('none')
    })
  })

  it('invalid inputs are refused DR001 by the writer (and by the table)', async () => {
    const profile = await createProfile('official', 'DEMO N9')
    const bad: Array<[string, unknown[]]> = [
      ['rate not canonical', [profile, 'EUR', 'DZD', '150.5', null, null]], ['rate out of range', [profile, 'EUR', 'DZD', '1000000000.0000000001', null, null]],
      ['rate zero', [profile, 'EUR', 'DZD', '0.0000000000', null, null]], ['base = quote', [profile, 'EUR', 'EUR', '1.0000000000', null, null]],
      ['unknown currency', [profile, 'GBP', 'DZD', '1.0000000000', null, null]], ['half an expected head', [profile, 'EUR', 'DZD', '1.0000000000', 1, null]],
    ]
    for (const [what, args] of bad) {
      await rolledBack(manager, async () => {
        expect(await refusal(manager, 'SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[0].id, randomUUID(), ...args]), what).toBe('DR001')
      })
    }
    for (const [what, increments] of [['k = 0', { DZD: 0 }], ['k too large', { DZD: 1000001 }], ['not a registry currency', { GBP: 5 }], ['a fraction', { DZD: 1.5 }]] as const) {
      await rolledBack(manager, async () => {
        expect(await refusal(manager, 'SELECT public.djs_r29_store_rules_set($1, $2, gen_random_uuid(), $3::jsonb, NULL, NULL)', [ownerId, sessions[0].id, JSON.stringify(increments)]), what).toBe('DR001')
      })
    }
    for (const label of ['', ' DEMO', 'x'.repeat(257)]) {
      await rolledBack(manager, async () => {
        const op = await hold(manager, 'pricing.createRateProfile', null, { kind: 'official', label })
        expect(await refusal(manager, 'SELECT public.djs_r29_profile_create($1, $2, $3, $4, $5)', [ownerId, sessions[0].id, op, 'official', label]), JSON.stringify(label.slice(0, 10))).toBe('DR001')
      })
    }
  })

  it('a stale expected head is a conflict (DR004), never last-write-wins; a deactivated profile takes no rate', async () => {
    const profile = await createProfile('official', 'DEMO Tête')
    const first = await setRate(profile, 'EUR', 'DZD', '150.0000000000')
    await rolledBack(manager, async () => {
      const request = { profile, base: 'EUR', quote: 'DZD', rate: '151.0000000000', expectedActive: null, expectedRevision: null }
      const op = await hold(manager, 'pricing.setExchangeRate', profile, request)
      expect(await refusal(manager, 'SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[0].id, op, profile, 'EUR', 'DZD', '151.0000000000', null, null])).toBe('DR004')
    })
    expect((await installer.query('SELECT superseded_at FROM public.exchange_rates WHERE id = $1', [first])).rows[0].superseded_at).toBeNull()
  })
})

describe('gold quotes in a stated currency', () => {
  it('one USD form; per-currency chains; a cross-currency successor and a revision gap refused; concurrent first USD quotes: one wins', async () => {
    await rolledBack(installer, async () => {
      expect(await refusal(installer, "INSERT INTO public.gold_quotes (karat, revision, currency, amount_per_gram, created_by_id) VALUES ('22', 1, 'USD', '70.0000', $1)", [ownerId])).toBe('23514 gold_quotes_currency_form_check')
      expect(await refusal(installer, "INSERT INTO public.gold_quotes (karat, revision, currency, usd_per_gram, amount_per_gram, created_by_id) VALUES ('22', 1, 'EUR', '70.0000', '70.0000', $1)", [ownerId])).toBe('23514 gold_quotes_currency_form_check')
      const usd = await insertRow(installer, 'gold_quotes', { karat: '22', revision: 1, usd_per_gram: '70.0000', created_by_id: ownerId })
      const eur = await insertRow(installer, 'gold_quotes', { karat: '22', revision: 1, currency: 'EUR', amount_per_gram: '65.0000', created_by_id: ownerId })
      expect(usd).not.toBe(eur)
      await installer.query('UPDATE public.gold_quotes SET superseded_at = now() WHERE id = $1', [usd])
      expect(await refusal(installer, "INSERT INTO public.gold_quotes (karat, revision, supersedes_id, currency, amount_per_gram, created_by_id) VALUES ('22', 2, $1, 'AED', '250.0000', $2)", [usd, ownerId])).toBe('23514 djs_gold_quote_guard')
      expect(await refusal(installer, "INSERT INTO public.gold_quotes (karat, revision, supersedes_id, usd_per_gram, created_by_id) VALUES ('22', 3, $1, '71.0000', $2)", [usd, ownerId])).toBe('23514 djs_gold_quote_guard')
    })
    const first = await asInstaller()
    const second = await asInstaller()
    try {
      // The PID first: a client runs one query at a time, so asked later it would wait behind its own INSERT.
      const secondPid = await pidOf(second)
      await first.query('BEGIN')
      await second.query('BEGIN')
      await first.query("INSERT INTO public.gold_quotes (karat, revision, usd_per_gram, created_by_id) VALUES ('21', 1, '60.0000', $1)", [ownerId])
      const late = second.query("INSERT INTO public.gold_quotes (karat, revision, usd_per_gram, created_by_id) VALUES ('21', 1, '61.0000', $1)", [ownerId]).then(() => 'none', (e: { code?: string }) => e.code)
      await blocked(observer, secondPid)
      await first.query('ROLLBACK')
      expect(await late).toBe('none')
      await second.query('ROLLBACK')
    } finally { await first.end(); await second.end() }
  })
})

describe('engine v1 on the fully migrated schema (USD store, legacy quote): exactly as before', () => {
  it('a v1 draft, review, approval, activation and publication pass; a v1 binding of a stated quote is refused', async () => {
    await rolledBack(installer, async () => {
      await asEditor(installer)
      await installer.query("UPDATE public.store_currency SET currency = 'USD' WHERE id = 1")
      const product = (await installer.query("INSERT INTO public.jewelry_products (slug, currency) VALUES ('demo-r29s3b-v1', 'USD') RETURNING id")).rows[0].id as number
      const quote = await insertRow(installer, 'gold_quotes', { karat: '24', revision: 1, usd_per_gram: '80.0000', created_by_id: ownerId })
      const eur = await insertRow(installer, 'gold_quotes', { karat: '24', revision: 1, currency: 'EUR', amount_per_gram: '75.0000', created_by_id: ownerId })
      const v1 = (quoteId: number) => ({ product_id: product, revision: 1, karat: '24', pricing_currency: 'USD', gold_quote_id: quoteId, quote_revision: 1, quote_usd_per_gram: '80.0000',
        inputs: JSON.stringify({ karat: 24 }), canonical_inputs: JSON.stringify({ karat: 24, pricingCurrency: 'USD', goldQuote: { karat: 24, currency: 'USD', usdPerGram: '80.0000' }, charges: [], tax: { mode: 'exclusive', ratePercent: '20.0000' } }),
        evidence: JSON.stringify({ legalTaxRule: 'unsupported', valuationBasis: '1/1', exactNet: '2/1' }), net_minor: '1000', tax_minor: '200', gross_minor: '1200',
        below_valuation_basis: false, legal_tax_rule: 'unsupported', calculation_digest: sha256('demo v1'), created_by_id: ownerId })
      expect(await refusal(installer, `INSERT INTO public.calculated_price_drafts (${Object.keys(v1(eur)).join(', ')}) VALUES (${Object.keys(v1(eur)).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(v1(eur)))).toBe('23514 djs_calc_draft_quote')
      const draft = await insertRow(installer, 'calculated_price_drafts', v1(quote))
      const approval = await approve(installer, product, draft)
      const activation = await activate(installer, product, approval)
      expect((await installer.query('SELECT pricing_currency, pricing_engine FROM public.calculated_price_activations WHERE id = $1', [activation])).rows[0]).toEqual({ pricing_currency: 'USD', pricing_engine: null })
      expect(await refusal(installer, `UPDATE public.jewelry_products SET _status = 'published', pricing_method = 'calculated', calculated_price_minor = 1200, calculated_activation_id = $2, currency = 'USD' WHERE id = $1`, [product, activation])).toBe('none')
    })
  })
})

describe('engine v2: the pricing chain with the pure v2 engine, the stale reasons and published-price stability', () => {
  let profile: { id: number; kind: string; label: string }
  let other: number
  let quote: { id: number; revision: number; amount: string; currency: string }

  beforeAll(async () => {
    await installer.query("UPDATE public.store_currency SET currency = 'DZD' WHERE id = 1")
    profile = { id: await createProfile('supplier', 'DEMO Fournisseur fictif'), kind: 'supplier', label: 'DEMO Fournisseur fictif' }
    other = await createProfile('market', 'DEMO Marché fictif')
    await setRate(profile.id, 'EUR', 'DZD', '150.0000000000')
    await setRate(other, 'EUR', 'DZD', '160.0000000000')
    quote = { id: await insertRow(installer, 'gold_quotes', { karat: '18', revision: 1, currency: 'EUR', amount_per_gram: '100.0000', created_by_id: ownerId }), revision: 1, amount: '100', currency: 'EUR' }
  })

  /** The profile's active EUR → DZD rate and the active store rules, as a draft binds them now. */
  async function current(c: Client, profileId = profile.id) {
    const r = (await c.query("SELECT id, revision, rate FROM public.exchange_rates WHERE profile_id = $1 AND base_currency = 'EUR' AND quote_currency = 'DZD' AND superseded_at IS NULL", [profileId])).rows[0]
    const s = (await c.query('SELECT id, revision, increments FROM public.store_pricing_rule_revisions WHERE superseded_at IS NULL')).rows[0]
    return { rate: { id: r.id as number, revision: r.revision as number, rate: r.rate as string, base: 'EUR' },
      rules: s ? { id: s.id as number, revision: s.revision as number, k: Number(s.increments.DZD ?? 1) } : undefined }
  }

  /** A product with a v2 converted draft (rolled back or committed by the caller), bound to the current rate and rules. */
  async function draftV2(c: Client, slug: string, overrides: Partial<V2Draft> = {}): Promise<{ product: number; draft: number; gross: string }> {
    const product = (await c.query("INSERT INTO public.jewelry_products (slug, currency) VALUES ($1, 'DZD') RETURNING id", [slug])).rows[0].id as number
    const row = v2DraftRow({ product, quote, profile, ...(await current(installer, overrides.profile?.id)), selling: 'DZD', mode: 'converted', ...overrides })
    return { product, draft: await insertRow(c, 'calculated_price_drafts', row.values), gross: row.values.gross_minor as string }
  }

  it('a converted draft without a profile, or with another profile\'s rate, is refused; the chain inserts and approves', async () => {
    await rolledBack(installer, async () => {
      await asEditor(installer)
      const product = (await installer.query("INSERT INTO public.jewelry_products (slug, currency) VALUES ('demo-r29s3b-t17', 'DZD') RETURNING id")).rows[0].id as number
      const row = v2DraftRow({ product, quote, profile, ...(await current(installer)), selling: 'DZD', mode: 'converted' })
      expect(await refusal(installer, `INSERT INTO public.calculated_price_drafts (${Object.keys(row.values).join(', ')}) VALUES (${Object.keys(row.values).map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values({ ...row.values, profile_id: null, profile_kind: null, profile_label: null }))).toMatch(/^(23514 calculated_price_drafts_r29_check|DR001)$/)
      const otherRate = (await installer.query('SELECT id FROM public.exchange_rates WHERE profile_id = $1', [other])).rows[0].id as number
      expect(await refusal(installer, `INSERT INTO public.calculated_price_drafts (${Object.keys(row.values).join(', ')}) VALUES (${Object.keys(row.values).map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values({ ...row.values, rate_entry_id: otherRate }))).toBe('23514 djs_calc_draft_rate')
      const draft = await insertRow(installer, 'calculated_price_drafts', row.values)
      expect(await approve(installer, product, draft)).toBeGreaterThan(0)
    })
  })

  it('the Manager inserts a v2 draft directly under the pricing hold', async () => {
    // The Manager only reads products: the installer creates and commits the product; the Manager inserts the draft.
    const product = await committed(installer, async () => {
      await asEditor(installer)
      const id = (await installer.query("INSERT INTO public.jewelry_products (slug, currency) VALUES ('demo-r29s3b-manager', 'DZD') RETURNING id")).rows[0].id as number
      await installer.query("REVOKE djs_product_editor FROM CURRENT_USER GRANTED BY CURRENT_USER")
      return id
    })
    await rolledBack(manager, async () => {
      const row = v2DraftRow({ product, quote, profile, ...(await current(installer)), selling: 'DZD', mode: 'converted' })
      expect(await insertRow(manager, 'calculated_price_drafts', row.values)).toBeGreaterThan(0)
    })
  })

  /** Committed: a product, its v2 draft and the draft's making review, made before the change under test. */
  async function reviewedDraftV2(slug: string): Promise<{ product: number; draft: number; review: number }> {
    return committed(installer, async () => {
      await asEditor(installer)
      const { product, draft } = await draftV2(installer, slug)
      const review = await overlapReview(installer, product, draft)
      await installer.query("REVOKE djs_product_editor FROM CURRENT_USER GRANTED BY CURRENT_USER")
      return { product, draft, review }
    })
  }

  it('the bound rate superseded stales the approval (rate_changed); another profile\'s rate changes nothing', async () => {
    const { product, draft, review } = await reviewedDraftV2('demo-r29s3b-t10')
    await setRate(other, 'EUR', 'DZD', '161.0000000000')
    await rolledBack(installer, async () => { await asEditor(installer); expect(await approve(installer, product, draft, 0, null, review)).toBeGreaterThan(0) })
    await setRate(profile.id, 'EUR', 'DZD', '152.0000000000')
    await rolledBack(installer, async () => {
      await asEditor(installer)
      expect(await approve(installer, product, draft, 0, null, review).then(() => 'none', (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`)).toBe('23514 djs_calc_approval_rate_changed')
    })
  })

  it('a store-rules revision for another currency changes nothing; one changing k for DZD stales (store_rounding_changed)', async () => {
    const { product, draft, review } = await reviewedDraftV2('demo-r29s3b-t18')
    await setRules({ EUR: 5 })
    await rolledBack(installer, async () => { await asEditor(installer); expect(await approve(installer, product, draft, 0, null, review)).toBeGreaterThan(0) })
    await setRules({ EUR: 5, DZD: 100 })
    await rolledBack(installer, async () => {
      await asEditor(installer)
      expect(await approve(installer, product, draft, 0, null, review).then(() => 'none', (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`)).toBe('23514 djs_calc_approval_store_rounding_changed')
    })
    await setRules({})
  })

  it('activated and published, a rate change leaves every stored price; hide and re-publish is refused', async () => {
    const { product, activation } = await committed(installer, async () => {
      await asEditor(installer)
      const { product, draft, gross } = await draftV2(installer, 'demo-r29s3b-t30')
      const approval = await approve(installer, product, draft, 3) // sessions 3 and 4, this test's own
      const activation = await activate(installer, product, approval, 4)
      await publish(installer, product, activation, gross, 'DZD')
      await installer.query("REVOKE djs_product_editor FROM CURRENT_USER GRANTED BY CURRENT_USER")
      return { product, activation }
    })
    const snapshot = async () => JSON.stringify([(await installer.query('SELECT calculated_price_minor, calculated_activation_id, currency, _status FROM public.jewelry_products WHERE id = $1', [product])).rows,
      (await installer.query('SELECT * FROM public.calculated_price_activations WHERE id = $1', [activation])).rows])
    const before = await snapshot()
    await setRate(profile.id, 'EUR', 'DZD', '153.0000000000')
    expect(await snapshot()).toBe(before) // the stored price and its activation unchanged by the rate change
    expect(await rolledBack(manager, () => refusal(manager, 'UPDATE public.jewelry_products SET calculated_price_minor = 1 WHERE id = $1', [product]))).toBe('42501') // the Manager cannot write the stored price
    await rolledBack(installer, async () => {
      await asEditor(installer)
      await installer.query("UPDATE public.jewelry_products SET _status = 'draft' WHERE id = $1", [product])
      expect(await refusal(installer, "UPDATE public.jewelry_products SET _status = 'published' WHERE id = $1", [product])).toBe('23514 djs_calc_price_rate_changed') // re-publishing after the rate change is refused
    })
  })

  it('deactivating the bound profile stales (profile_changed); activation is refused too', async () => {
    const owned = { id: await createProfile('custom', 'DEMO À désactiver'), kind: 'custom', label: 'DEMO À désactiver' }
    await setRate(owned.id, 'EUR', 'DZD', '149.0000000000')
    const { product, approval } = await committed(installer, async () => {
      await asEditor(installer)
      const { product, draft } = await draftV2(installer, 'demo-r29s3b-t13', { profile: owned })
      const approval = await approve(installer, product, draft, 5) // sessions 5 and 6, this test's own
      await installer.query("REVOKE djs_product_editor FROM CURRENT_USER GRANTED BY CURRENT_USER")
      return { product, approval }
    })
    await committed(manager, async () => {
      const op = await hold(manager, 'pricing.deactivateRateProfile', owned.id, { profile: owned.id })
      await manager.query('SELECT public.djs_r29_profile_deactivate($1, $2, $3, $4)', [ownerId, sessions[0].id, op, owned.id])
    })
    await rolledBack(installer, async () => {
      await asEditor(installer)
      expect(await activate(installer, product, approval, 6).then(() => 'none', (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`)).toBe('23514 djs_calc_activation_profile_changed')
    })
  })

  it('superseding the USD quote of the same karat changes nothing for the EUR chain', async () => {
    await rolledBack(installer, async () => {
      await asEditor(installer)
      const usd = await insertRow(installer, 'gold_quotes', { karat: '18', revision: 1, usd_per_gram: '90.0000', created_by_id: ownerId })
      await installer.query('UPDATE public.gold_quotes SET superseded_at = now() WHERE id = $1', [usd])
      await insertRow(installer, 'gold_quotes', { karat: '18', revision: 2, supersedes_id: usd, usd_per_gram: '91.0000', created_by_id: ownerId })
      const { product, draft } = await draftV2(installer, 'demo-r29s3b-t12')
      expect(await approve(installer, product, draft)).toBeGreaterThan(0)
    })
  })

  it('the stored row reproduces its digest with the pure v2 engine; any binding changed gives another digest', async () => {
    await rolledBack(installer, async () => {
      await asEditor(installer)
      const { draft } = await draftV2(installer, 'demo-r29s3b-t22')
      const d = (await installer.query('SELECT * FROM public.calculated_price_drafts WHERE id = $1', [draft])).rows[0]
      const price = priced(d.inputs as PricingInputV2)
      const bindings: DraftBindingsV2 = { quote: { quoteId: d.gold_quote_id, karat: 18, currency: d.quote_currency, revision: Number(d.quote_revision), amountPerGram: d.quote_amount_per_gram },
        profile: { profileId: d.profile_id, kind: d.profile_kind, label: d.profile_label },
        rateEntry: { rateEntryId: d.rate_entry_id, revision: d.rate_entry_revision, base: d.rate_base, quote: d.rate_quote, rate: d.rate, direction: 'reference_to_selling' },
        storeRules: d.store_rules_id === null ? { kind: 'none', increment: 1 } : { kind: 'revision', revisionId: d.store_rules_id, revision: d.store_rules_revision, increment: d.store_rules_increment } }
      expect(sha256(calculationDigestTextV2(bindings, price))).toBe(d.calculation_digest)
      expect(sha256(calculationDigestTextV2({ ...bindings, rateEntry: { ...bindings.rateEntry!, revision: bindings.rateEntry!.revision + 1 } }, price))).not.toBe(d.calculation_digest)
    })
  })

  it('approval against a rate supersession in the opposite lock order: one waits, no deadlock (40P01 fails the test)', async () => {
    const { product, draft, review } = await reviewedDraftV2('demo-r29s3b-lock') // reviewed before the change
    const approver = await asInstaller()
    try {
      const head = (await current(installer)).rate
      await manager.query('BEGIN')
      const request = { profile: profile.id, base: 'EUR', quote: 'DZD', rate: '154.0000000000', expectedActive: head.id, expectedRevision: head.revision }
      const op = await hold(manager, 'pricing.setExchangeRate', profile.id, request)
      await manager.query('SELECT public.djs_r29_rate_set($1, $2, $3, $4, $5, $6, $7, $8, $9)', [ownerId, sessions[0].id, op, profile.id, 'EUR', 'DZD', '154.0000000000', head.id, head.revision])
      await approver.query('BEGIN')
      await asEditor(approver)
      const pending = approve(approver, product, draft, 0, null, review).then(() => 'none', (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`)
      await blocked(observer, await pidOf(approver))
      await manager.query('COMMIT')
      expect(await pending).toBe('23514 djs_calc_approval_rate_changed')
      await approver.query('ROLLBACK')
    } finally {
      await manager.query('ROLLBACK').catch(() => undefined) // never left open by a failure (a warning after COMMIT)
      await approver.end()
    }
  })

  it('a v2 draft below its valuation basis with k > 1: its basis acknowledgement binds the quote by value, and the approval needs it', async () => {
    // The pure engine's vector (src/domain/calculated-pricing-v2.test.ts, « also compares the final net when k > 1 »),
    // in DZD: 0 % markup and 0 % tax, so the exact gross equals the basis B = 2 g × 100 EUR/g × the bound EUR → DZD rate
    // + 0.4 DZD of making; the store rules' k = 100 (1.00 DZD) rounds the gross half up to a whole dinar, down here, so the
    // final net is below B. Asserted first, so a different rate cannot pass silently.
    await setRules({ DZD: 100 })
    try {
      await rolledBack(installer, async () => {
        await asEditor(installer)
        const { product, draft } = await draftV2(installer, 'demo-r29s3b-below', {
          pricing: { making: { kind: 'fixed', amount: '0.4' }, method: { kind: 'cost_plus', markupPercent: '0' }, tax: { mode: 'exclusive', ratePercent: '0' } } })
        const d = (await installer.query('SELECT * FROM public.calculated_price_drafts WHERE id = $1', [draft])).rows[0]
        expect([d.below_valuation_basis, Number(d.store_rules_increment), d.quote_currency, d.quote_usd_per_gram]).toEqual([true, 100, 'EUR', null])
        // Without its acknowledgement, the approval of the below-basis v2 draft is refused.
        await installer.query('SAVEPOINT rp1_without_acknowledgement')
        expect(await approve(installer, product, draft).then(() => 'none', (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint}`))
          .toBe('23514 djs_calc_approval_acknowledgement')
        await installer.query('ROLLBACK TO SAVEPOINT rp1_without_acknowledgement')
        // The acknowledgement: the draft's revision, digest, exact basis and net, and its quote by value (currency and
        // amount per gram, no USD amount), under the pricing hold the v2 guard requires.
        const acknowledgement = await insertRow(installer, 'calculated_price_basis_acknowledgements', {
          product_id: product, draft_id: draft, draft_revision: d.revision, calculation_digest: d.calculation_digest, gold_quote_id: d.gold_quote_id,
          quote_karat: d.karat, quote_revision: d.quote_revision, quote_usd_per_gram: null, quote_currency: d.quote_currency, quote_amount_per_gram: d.quote_amount_per_gram,
          valuation_basis: d.evidence.valuationBasis, exact_net: d.evidence.exactNet, statement_version: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION, acknowledged_by_id: ownerId })
        expect(acknowledgement).toBeGreaterThan(0)
        // The approval names it, and passes.
        expect(await approve(installer, product, draft, 0, acknowledgement)).toBeGreaterThan(0)
      })
    } finally { await setRules({}) }
  })
})

describe('down, a failure inside the migration and an upgrade from a 0–18 ledger, on databases of their own', () => {
  it('down is refused once profile file 19 is installed', async () => {
    await rolledBack(installer, async () => {
      expect(await refusal(installer, await s3b.downSql())).toBe('P0001')
    })
  })

  it('on migrations only: a drifted guard refuses up, changing nothing; existing quotes keep their bytes; down refuses v2 rows, else restores', async () => {
    const steps = await asInstaller(STEPS)
    try {
      const index = migrations.findIndex((m) => m.name === '20261130_120000_r29_s3b_pricing_chain')
      await runMigrations(steps, migrations.slice(0, index))
      const user = (await steps.query("INSERT INTO public.users (email) VALUES ('owner@r29-s3b-steps.invalid') RETURNING id")).rows[0].id as number
      await steps.query("INSERT INTO public.gold_quotes (karat, revision, usd_per_gram, created_by_id) VALUES ('18', 1, '75.0000', $1)", [user])
      const quotes = async () => JSON.stringify((await steps.query('SELECT id, karat, revision, usd_per_gram, supersedes_id, superseded_at, created_by_id, updated_at, created_at FROM public.gold_quotes ORDER BY id')).rows)
      const before = await quotes()
      const db = { db: migrationDatabase(steps) } as never
      await rolledBack(steps, async () => {
        await steps.query("DO $d$ BEGIN EXECUTE pg_catalog.replace(pg_catalog.pg_get_functiondef('public.djs_gold_quote_guard()'::regprocedure), 'gold quotes cannot be deleted', 'gold quotes cannot be removed'); END $d$")
        expect(await refusal(steps, s3b.UP_SQL)).toBe('P0001')
        expect((await steps.query("SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid = 'public.gold_quotes'::regclass AND attname = 'currency'")).rows[0].n).toBe(0)
      })
      await runMigrations(steps, migrations.slice(0, index + 1))
      expect(await quotes()).toBe(before)
      await rolledBack(steps, async () => {
        await steps.query("INSERT INTO public.gold_quotes (karat, revision, currency, amount_per_gram, created_by_id) VALUES ('18', 1, 'EUR', '70.0000', $1)", [user])
        expect(await refusal(steps, await s3b.downSql())).toBe('P0001')
      })
      await rolledBack(steps, async () => {
        await s3b.down(db)
        expect(await quotes()).toBe(before)
        expect((await steps.query("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'gold_quotes_one_active_per_karat'")).rows[0].n).toBe(1)
        await s3b.up(db)
      })
    } finally { await steps.end() }
  })

  it('a 0–18 ledger: named and refused by the local installer, appended by upgradeV3Profile, then the verifier passes', async () => {
    // V3 roles are cluster-wide, so file 00 refuses while the main install's exist. This test runs last: it
    // first discards the main install (the databases, then the V3 roles).
    for (const c of [installer, observer, manager]) await c.end().catch(() => undefined)
    const superuser = await open(testDatabaseSettings().raw)
    try {
      for (const db of [DATABASE, STEPS]) await superuser.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)
      for (const role of V3_PROFILE_ROLES) await superuser.query(`DROP ROLE IF EXISTS ${role}`)
      expect((await superuser.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY ($1::text[])', [[...V3_PROFILE_ROLES]])).rows[0].n, 'no V3 role left').toBe(0)
    } finally { await superuser.end() }
    const asBefore = () => asInstaller(BEFORE)
    const c = await asBefore()
    try { await runMigrations(c, migrations) } finally { await c.end() }
    const profile = readV3Profile(ROOT)
    expect([profile[19].file, profile[20].file, profile.at(-1)!.file]).toEqual([R29_FILE, HOMEPAGE_FILE, PUBLIC_COLLECTIONS_FILE]) // file 20 follows file 19, then file 21
    for (const step of profile.slice(0, 19)) await applyV3File(asBefore, BEFORE, step)
    const setup = await asBefore()
    try {
      for (const m of await installerMemberships(setup)) if (m.grantor === INSTALLER && !m.admin) await setup.query(`REVOKE ${m.role} FROM CURRENT_USER GRANTED BY CURRENT_USER`)
      await setup.query(`REVOKE TEMPORARY ON DATABASE ${BEFORE} FROM PUBLIC`)
    } finally { await setup.end() }
    await expect(installV3Local(localTarget(uriFor(INSTALLER, installerPassword, BEFORE), BEFORE), { root: ROOT, home })).rejects.toThrow(/installed before multi-currency pricing \(ledger 19\/22 files/)
    expect(await upgradeV3Profile(asBefore, { database: BEFORE, root: ROOT })).toEqual([R29_FILE, HOMEPAGE_FILE, PUBLIC_COLLECTIONS_FILE])
    const after = await asBefore()
    try {
      expect((await installerMemberships(after)).every((m) => m.admin && !m.set && !m.inherit)).toBe(true)
      const report = await verifyV3Database(after, { root: ROOT, database: BEFORE })
      expect(report.checks.filter((x) => x.problems.length).map((x) => x.id), formatV3Report(report).join('\n')).toEqual([])
    } finally { await after.end() }
  }, 240_000)
})
