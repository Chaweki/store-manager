// Native collection writes, without Payload.
//
// Intended successors of the Manager's three collection writes:
// - `createCollection`, POST /manager/api/collections;
// - `updateCollection`, PUT /manager/api/collections/:id;
// - the delete of DELETE /manager/api/collections/:id: the route's `findByID`
//   then the collection row is deleted.
// The Manager's routes reach them through src/cms/native-collection-writes.ts;
// there are never two authoritative write paths.
//
// Each operation, in this order:
// 1. the owner principal and every argument are checked; nothing is sent
//    before both pass;
// 2. one READ COMMITTED transaction through `withTransaction` (COMMIT tag
//    checked, rollback on any failure);
// 3. advisory lock 207209 as the first statement (catalog-writes/shared.ts),
//    then the collection row, then its versions;
// 4. the rows Payload 3.90.2 writes for the same Manager service, one Payload
//    call at a time, read from the installed source:
//    - `payload.create(draft)`: the main row (`_status` 'draft') and its
//      locale row, then a version copied from it (`latest`, `version_*` equal
//      to the main row's);
//    - `payload.update(draft: true)` (a draft save): no main-row write; a new
//      version merged from the merge base, `version__status` 'draft',
//      `version_updated_at` = the version's own `updated_at`;
//    - `payload.update(draft: false)` (a publication): the main row takes the
//      merged document (`stable_id`, `created_at` from the merge base, a new
//      `updated_at`, `_status` 'published') and its locale rows are replaced;
//      then a version copied from the main row;
//    - after every new version: `latest` is cleared on every other version of
//      the collection with an earlier `updated_at` (createVersion), and
//      versions beyond the 100 most recent by `updated_at` are deleted
//      (`maxPerDoc` 100, enforceMaxVersions);
//    - the merge base is the collection's version flagged `latest` with the
//      greatest `updated_at` (getLatestCollectionVersion), or the main row
//      when no version is flagged;
//    - a rename and a delete remove the collection's `/admin` edit locks
//      (`payload_locked_documents` rows whose `document` relation names it):
//      `checkDocumentLockStatus`, called by every update and delete with the
//      Local API's default `overrideLock: true`, always deletes them, before
//      Payload writes the collection row; here too, before the row lock;
//    - a delete removes the collection's versions, then its main row (locale
//      rows cascade).
//
// Differences from Payload. Only the last three change stored values, each
// where Payload's result is wrong or inert:
// - collection create and update also take 207209 first; Payload takes it
//   only for a collection delete. It orders them after product
//   writers instead of beside them;
// - after 207209, every lock wait is capped at 5 s (`lockCatalogWrites`), so
//   a writer that does not take 207209 (`/admin`, REST) cannot hold the
//   product writers behind a native wait indefinitely; a capped wait is the
//   conflict 'collection-busy' and nothing is written. Payload's waits are
//   uncapped;
// - the main row is changed with UPDATE (a no-key row lock), not Payload's
//   INSERT … ON CONFLICT DO UPDATE SET id = … (a key-exclusive lock that also
//   blocks product foreign-key checks); an update or delete first locks the
//   collection row (FOR NO KEY UPDATE / FOR UPDATE) after 207209;
// - `latest` is cleared only on versions where it is not already false;
// - values Payload round-trips through JavaScript (`version_created_at`, the
//   base's `stable_id`) are copied by PostgreSQL from the base row;
// - a create's main row gets one reading for `created_at` and `updated_at`;
//   Payload takes two, which can differ by a millisecond;
// - timestamps strictly increase within one operation, and a rename starts
//   after the newest `updated_at` the collection holds
//   (catalog-writes/shared.ts `operationClock`). Payload stamps with the
//   host clock alone: when the latest version is dated after it, Payload's
//   new version does not clear that flag, its next step merges from the
//   stale version, and the French name of a rename is lost on the published
//   row (proved by an integration test on PostgreSQL);
// - the `payload_preferences` rows keyed `collection-jewelry-collections-<id>`
//   that Payload's delete removes are left: Payload internal tables stay
//   untouched unless their state changes behaviour, as
//   the edit locks above do. A preference key names a serial id that is never
//   reused, so it stays inert.
//
// Errors are NativeOperationError values with a fixed message and a declared
// reason, which the route maps to the text the Manager shows.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import { holdOwnerSession, isAuthorityFenced, isAuthorityRefused } from '../../auth/authority-hold'
import { SESSION_ID_PATTERN } from '../../auth/session-token'
import type { ConnectionProvider } from '../../db/connection'
import type { Queryable } from '../../db/queryable'
import { withTransaction } from '../../db/transaction'
import { NativeOperationError, nativeReasons, sqlStateOf, type NativeReason } from '../../security/native-error'
import { floorStamp, isRowId, isoUtc, lockCatalogWrites, one, operationClock, requireOwner, run, violatedConstraint, type OperationClock, type WriteRow } from '../catalog-writes/shared'
import { COLLECTION_INPUT_REASONS, checkCollectionCreate, checkCollectionUpdate, isCollectionId, type NativeCollectionCreate, type NativeCollectionUpdate } from './collection-input'

export const COLLECTION_CREATE_OPERATION = 'collections.create'
export const COLLECTION_UPDATE_OPERATION = 'collections.update'
export const COLLECTION_DELETE_OPERATION = 'collections.delete'

export const COLLECTION_WRITE_REASONS = nativeReasons(
  'collection-identifier-taken',
  'collection-identifier-conflict',
  'collection-not-found',
  'collection-in-use',
  'collection-fields-invalid',
  'collection-busy',
)
const R = COLLECTION_WRITE_REASONS
export { COLLECTION_INPUT_REASONS }

/** Payload's `maxPerDoc` default for `jewelry-collections` (versions: { drafts: true }). */
export const COLLECTION_MAX_VERSIONS = 100

const STABLE_ID_INDEX = 'jewelry_collections_stable_id_idx'

/** Payload's `defaultMaxTextLength` (config/defaults.js), applied by its text validator to `stableId` and `name` on a publication. */
export const PAYLOAD_MAX_TEXT_LENGTH = 40_000

type Locale = 'fr' | 'ar'
type Names = ReadonlyMap<Locale, string | null>
type Status = 'draft' | 'published'

// ---------------------------------------------------------------------------
// Statements. Constant text; every value is bound.

export const COLLECTION_SQL = Object.freeze({
  identifierTaken: 'SELECT EXISTS (SELECT 1 FROM public.jewelry_collections WHERE stable_id = $1) AS taken',
  insertMain: `INSERT INTO public.jewelry_collections (stable_id, updated_at, created_at, _status)
VALUES ($1, $2::timestamptz, $2::timestamptz, 'draft') RETURNING id`,
  insertMainLocale: 'INSERT INTO public.jewelry_collections_locales (name, _locale, _parent_id) VALUES ($1, $2::public._locales, $3)',
  deleteMainLocales: 'DELETE FROM public.jewelry_collections_locales WHERE _parent_id = $1',
  lockMainForUpdate: 'SELECT _status::text AS status FROM public.jewelry_collections WHERE id = $1 FOR NO KEY UPDATE',
  lockMainForDelete: 'SELECT id FROM public.jewelry_collections WHERE id = $1 FOR UPDATE',
  latestVersion: `SELECT id, version_stable_id AS stable_id FROM public._jewelry_collections_v
WHERE parent_id = $1 AND latest = true ORDER BY updated_at DESC, id DESC LIMIT 1`,
  versionNames: 'SELECT _locale::text AS locale, version_name AS name FROM public._jewelry_collections_v_locales WHERE _parent_id = $1 ORDER BY id',
  mainBase: 'SELECT stable_id FROM public.jewelry_collections WHERE id = $1',
  mainNames: 'SELECT _locale::text AS locale, name FROM public.jewelry_collections_locales WHERE _parent_id = $1 ORDER BY id',
  // $1 parent, $2 stable id, $3 version_updated_at, $4 version status, $5 the version row's created_at = updated_at.
  insertVersionFromMain: `INSERT INTO public._jewelry_collections_v
  (parent_id, version_stable_id, version_updated_at, version_created_at, version__status, created_at, updated_at, latest)
SELECT m.id, $2, $3::timestamptz, m.created_at, $4::public.enum__jewelry_collections_v_version_status, $5::timestamptz, $5::timestamptz, true
FROM public.jewelry_collections m WHERE m.id = $1 RETURNING id`,
  // As above, with version_created_at from the base version $6.
  insertVersionFromVersion: `INSERT INTO public._jewelry_collections_v
  (parent_id, version_stable_id, version_updated_at, version_created_at, version__status, created_at, updated_at, latest)
SELECT $1, $2, $3::timestamptz, b.version_created_at, $4::public.enum__jewelry_collections_v_version_status, $5::timestamptz, $5::timestamptz, true
FROM public._jewelry_collections_v b WHERE b.id = $6 AND b.parent_id = $1 RETURNING id`,
  insertVersionLocale: 'INSERT INTO public._jewelry_collections_v_locales (version_name, _locale, _parent_id) VALUES ($1, $2::public._locales, $3)',
  clearOlderLatest: `UPDATE public._jewelry_collections_v SET latest = false
WHERE parent_id = $1 AND id <> $2 AND updated_at < $3::timestamptz AND latest IS DISTINCT FROM false`,
  pruneVersions: `DELETE FROM public._jewelry_collections_v WHERE parent_id = $1 AND updated_at <= (
  SELECT o.updated_at FROM public._jewelry_collections_v o WHERE o.parent_id = $1 ORDER BY o.updated_at DESC OFFSET ${COLLECTION_MAX_VERSIONS} LIMIT 1)`,
  publishMainFromVersion: `UPDATE public.jewelry_collections m
SET stable_id = b.version_stable_id, created_at = b.version_created_at, updated_at = $2::timestamptz, _status = 'published'
FROM public._jewelry_collections_v b WHERE m.id = $1 AND b.id = $3 AND b.parent_id = $1 RETURNING m.id`,
  publishMainFromMain: `UPDATE public.jewelry_collections SET updated_at = $2::timestamptz, _status = 'published' WHERE id = $1 RETURNING id`,
  referenced: `SELECT (EXISTS (SELECT 1 FROM public.jewelry_products WHERE collection_id = $1)
  OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_collection_id = $1)) AS referenced`,
  deleteVersions: 'DELETE FROM public._jewelry_collections_v WHERE parent_id = $1',
  deleteMain: 'DELETE FROM public.jewelry_collections WHERE id = $1 RETURNING id',
  // The reviewed delete (040-collection-delete.sql), and whether it is installed (schema-qualified).
  deleteDefinerInstalled: "SELECT pg_catalog.to_regprocedure('public.djs_collection_delete(integer,pg_catalog.text,integer)') IS NOT NULL AS installed",
  deleteByDefiner: 'SELECT public.djs_collection_delete($1::integer, $2::text, $3::integer) AS id',
  // checkDocumentLockStatus: the lock documents whose `document` relation names this collection (their relation rows cascade).
  deleteEditLocks: `DELETE FROM public.payload_locked_documents WHERE id IN (
  SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_collections_id = $1)`,
  // The newest timestamp the collection holds, for the operation clock's floor.
  newestStamp: `SELECT ${isoUtc('max(s.t)')} AS stamp FROM (
  SELECT m.updated_at AS t FROM public.jewelry_collections m WHERE m.id = $1
  UNION ALL SELECT v.updated_at FROM public._jewelry_collections_v v WHERE v.parent_id = $1) s WHERE isfinite(s.t)`,
})
const S = COLLECTION_SQL

// ---------------------------------------------------------------------------
// The primitives: one Payload call each, on the operation's transaction.

type Base = { readonly kind: 'version'; readonly versionId: number; readonly stableId: string | null; readonly names: Names }
  | { readonly kind: 'main'; readonly stableId: string | null; readonly names: Names }

type Context = { readonly tx: Queryable; readonly operation: string; readonly now: OperationClock }

const unreadable = (operation: string) => new NativeOperationError(operation, 'unreadable')
const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string'

function namesFrom(operation: string, rows: readonly Readonly<Record<string, unknown>>[]): Names {
  const names = new Map<Locale, string | null>()
  for (const { locale, name } of rows) {
    if ((locale !== 'fr' && locale !== 'ar') || !nullableText(name) || names.has(locale)) throw unreadable(operation)
    names.set(locale, name)
  }
  return names
}

/** Payload's merge of a localized field: the base's locales, with `locale` set to `name`. Key order: the base's, then the new one. */
function withName(names: Names, locale: Locale, name: string | undefined): Names {
  if (name === undefined) return names
  const merged = new Map(names)
  merged.set(locale, name)
  return merged
}

async function mergeBase({ tx, operation }: Context, id: number): Promise<Base> {
  const latest = await run(tx, operation, S.latestVersion, [id])
  if (latest.length > 0) {
    const { id: versionId, stable_id: stableId } = latest[0]
    if (!isRowId(versionId) || !nullableText(stableId)) throw unreadable(operation)
    return { kind: 'version', versionId, stableId, names: namesFrom(operation, await run(tx, operation, S.versionNames, [versionId])) }
  }
  const main = await one(tx, operation, S.mainBase, [id])
  if (!nullableText(main.stable_id)) throw unreadable(operation)
  return { kind: 'main', stableId: main.stable_id, names: namesFrom(operation, await run(tx, operation, S.mainNames, [id])) }
}

async function insertLocales(tx: Queryable, operation: string, text: string, parent: number, names: Names): Promise<void> {
  for (const [locale, name] of names) await run(tx, operation, text, [name, locale, parent])
}

/**
 * createVersion + enforceMaxVersions, for a version whose `version_created_at`
 * comes from `source`. `versionUpdatedAt` is the main row's `updated_at` for a
 * copy of the main row; for a draft save it is omitted and Payload's rule
 * applies: the version's own timestamp (saveVersion sets `updatedAt = now`).
 */
async function insertVersion(context: Context, parent: number, version: { stableId: string | null; versionUpdatedAt?: string; status: Status; names: Names }, source: Base | 'main'): Promise<number> {
  const { tx, operation, now } = context
  const stamp = now()
  const versionUpdatedAt = version.versionUpdatedAt ?? stamp
  const row = source === 'main' || source.kind === 'main'
    ? await one(tx, operation, S.insertVersionFromMain, [parent, version.stableId, versionUpdatedAt, version.status, stamp])
    : await one(tx, operation, S.insertVersionFromVersion, [parent, version.stableId, versionUpdatedAt, version.status, stamp, source.versionId])
  if (!isRowId(row.id)) throw unreadable(operation)
  await insertLocales(tx, operation, S.insertVersionLocale, row.id, version.names)
  await run(tx, operation, S.clearOlderLatest, [parent, row.id, stamp])
  await run(tx, operation, S.pruneVersions, [parent])
  return row.id
}

/** `payload.update({ draft: true, locale, data: { name } })`: a new draft version, no main-row write. */
async function saveDraft(context: Context, id: number, locale: Locale, name: string): Promise<void> {
  const base = await mergeBase(context, id)
  await insertVersion(context, id, { stableId: base.stableId, status: 'draft', names: withName(base.names, locale, name) }, base)
}

/**
 * `payload.update({ draft: false, locale, data: { _status: 'published', name? } })`.
 * Payload validates the merged document first: `stableId` and the `name` of
 * the written locale are required and at most 40,000 UTF-16 units long
 * (refused here as 'collection-fields-invalid').
 */
async function publish(context: Context, id: number, locale: Locale, name?: string): Promise<void> {
  const { tx, operation, now } = context
  const base = await mergeBase(context, id)
  const names = withName(base.names, locale, name)
  // Payload's text validator: required (no empty value) and at most `defaultMaxTextLength` UTF-16 units.
  const written = names.get(locale)
  if (!base.stableId || !written || base.stableId.length > PAYLOAD_MAX_TEXT_LENGTH || written.length > PAYLOAD_MAX_TEXT_LENGTH) {
    throw new NativeOperationError(operation, 'invalid', null, R['collection-fields-invalid'])
  }
  const updatedAt = now()
  try {
    const updated = base.kind === 'version'
      ? await run(tx, operation, S.publishMainFromVersion, [id, updatedAt, base.versionId])
      : await run(tx, operation, S.publishMainFromMain, [id, updatedAt])
    if (updated.length !== 1) throw unreadable(operation)
  } catch (error) {
    // A draft made outside the Manager can carry another collection's identifier.
    if (sqlStateOf(error) === '23505' && violatedConstraint(error, STABLE_ID_INDEX)) throw new NativeOperationError(operation, 'conflict', '23505', R['collection-identifier-conflict'])
    throw error
  }
  if (names.size > 0) {
    await run(tx, operation, S.deleteMainLocales, [id])
    await insertLocales(tx, operation, S.insertMainLocale, id, names)
  }
  await insertVersion(context, id, { stableId: base.stableId, versionUpdatedAt: updatedAt, status: 'published', names }, 'main')
}

function refuse(operation: string, reason: NativeReason, category: 'invalid' | 'not-found' = 'invalid'): never {
  throw new NativeOperationError(operation, category, null, reason)
}

/** A lock wait past the 5 s cap (55P03) is a conflict: the transaction is aborted and nothing was written. */
function capped<T>(operation: string, work: (tx: Queryable) => Promise<T>): (tx: Queryable) => Promise<T> {
  return async (tx) => {
    try {
      return await work(tx)
    } catch (error) {
      if (sqlStateOf(error) === '55P03') throw new NativeOperationError(operation, 'conflict', '55P03', R['collection-busy'])
      throw error
    }
  }
}

// ---------------------------------------------------------------------------
// The operations.

/**
 * The session the request authenticated. When given (the Manager's routes always give it), the write first locks the
 * owner and that session in its own transaction (src/server/auth/authority-hold.ts), before 207209: a sign-out that
 * committed first refuses it, a later one waits for it. `generation` is the Manager's external generation
 * (src/cms/runtime-generation.ts); where the reviewed hold is installed, the restore fence must be open at exactly that
 * generation, else 'unavailable' and nothing is written.
 */
export type SessionOptions = { readonly sessionId?: string; readonly generation?: number | null }

async function holdSession(tx: Queryable, operation: string, principal: OwnerPrincipal, options: SessionOptions): Promise<void> {
  if (!Object.prototype.hasOwnProperty.call(options, 'sessionId')) return
  try {
    await holdOwnerSession(tx, principal.userId, options.sessionId, options.generation)
  } catch (error) {
    if (isAuthorityRefused(error)) throw new NativeOperationError(operation, 'forbidden')
    if (isAuthorityFenced(error)) throw new NativeOperationError(operation, 'unavailable')
    throw error
  }
}

/**
 * `createCollection`: French draft, Arabic draft save, then the optional
 * publication, in one transaction. Returns the new collection's id.
 */
export async function createCollectionNative(provider: ConnectionProvider, principal: OwnerPrincipal, input: NativeCollectionCreate, options: SessionOptions = {}): Promise<{ id: number }> {
  const operation = COLLECTION_CREATE_OPERATION
  requireOwner(operation, principal)
  const checked = checkCollectionCreate(input)
  if (typeof checked === 'string') refuse(operation, checked)
  return withTransaction(provider, operation, capped(operation, async (tx) => {
    const context: Context = { tx, operation, now: operationClock() }
    await holdSession(tx, operation, principal, options)
    await lockCatalogWrites(tx, operation)
    const { taken } = await one(tx, operation, S.identifierTaken, [checked.stableId])
    if (typeof taken !== 'boolean') throw unreadable(operation)
    if (taken) throw new NativeOperationError(operation, 'conflict', null, R['collection-identifier-taken'])

    // payload.create({ locale: 'fr', draft: true, data: { stableId, name: nameFr, _status: 'draft' } })
    const createdAt = context.now()
    let id: unknown
    try {
      id = (await one(tx, operation, S.insertMain, [checked.stableId, createdAt])).id
    } catch (error) {
      // Only a writer that does not take 207209 can commit the same identifier in between: Payload's
      // create, or an /admin (REST) publication of a draft that carries the identifier.
      if (sqlStateOf(error) === '23505' && violatedConstraint(error, STABLE_ID_INDEX)) throw new NativeOperationError(operation, 'conflict', '23505', R['collection-identifier-conflict'])
      throw error
    }
    if (!isRowId(id)) throw unreadable(operation)
    const names: Names = new Map([['fr', checked.nameFr]])
    await insertLocales(tx, operation, S.insertMainLocale, id, names)
    await insertVersion(context, id, { stableId: checked.stableId, versionUpdatedAt: createdAt, status: 'draft', names }, 'main')

    // payload.update({ locale: 'ar', draft: true, data: { name: nameAr } })
    await saveDraft(context, id, 'ar', checked.nameAr)
    // payload.update({ locale: 'fr', draft: false, data: { _status: 'published' } })
    if (checked.publish) await publish(context, id, 'fr')
    return { id }
  }))
}

/**
 * `updateCollection`: a published collection stays published (both names
 * published at once); a draft stays a draft unless `publish` is true.
 */
export async function updateCollectionNative(provider: ConnectionProvider, principal: OwnerPrincipal, id: number, input: NativeCollectionUpdate, options: SessionOptions = {}): Promise<{ id: number }> {
  const operation = COLLECTION_UPDATE_OPERATION
  requireOwner(operation, principal)
  if (!isCollectionId(id)) refuse(operation, COLLECTION_INPUT_REASONS['collection-id-invalid'])
  const checked = checkCollectionUpdate(input)
  if (typeof checked === 'string') refuse(operation, checked)
  return withTransaction(provider, operation, capped(operation, async (tx) => {
    const context: Context = { tx, operation, now: operationClock() }
    await holdSession(tx, operation, principal, options)
    await lockCatalogWrites(tx, operation)
    // Payload's order: the edit locks (checkDocumentLockStatus) before the collection row (its upsert).
    // Locking the row first could deadlock with an /admin update that has already removed them.
    await run(tx, operation, S.deleteEditLocks, [id])
    const current = await run(tx, operation, S.lockMainForUpdate, [id])
    if (current.length === 0) refuse(operation, R['collection-not-found'], 'not-found')
    const status = current[0].status
    if (status !== null && status !== 'draft' && status !== 'published') throw unreadable(operation)
    context.now.after(floorStamp(operation, (await one(tx, operation, S.newestStamp, [id])).stamp))
    if (status === 'published') {
      await publish(context, id, 'fr', checked.nameFr)
      await publish(context, id, 'ar', checked.nameAr)
    } else {
      await saveDraft(context, id, 'fr', checked.nameFr)
      await saveDraft(context, id, 'ar', checked.nameAr)
      if (checked.publish) await publish(context, id, 'fr')
    }
    return { id }
  }))
}

/** The reviewed delete's refusals (040-collection-delete.sql): fixed SQLSTATEs, no values. */
export const COLLECTION_DELETE_DEFINER_STATES = Object.freeze({ invalid: 'DC001', authority: 'DC002', notFound: 'DC005', inUse: 'DC006' })

async function deleteByDefiner(tx: Queryable, operation: string, principal: OwnerPrincipal, id: number, sessionId: string | undefined): Promise<{ id: number }> {
  // The definer checks the session row; without the session's id there is nothing to check: refused, nothing sent.
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) throw new NativeOperationError(operation, 'forbidden')
  let deleted: WriteRow
  try {
    deleted = await one(tx, operation, S.deleteByDefiner, [principal.userId, sessionId, id])
  } catch (error) {
    const state = sqlStateOf(error)
    const D = COLLECTION_DELETE_DEFINER_STATES
    if (state === D.authority) throw new NativeOperationError(operation, 'forbidden')
    if (state === D.notFound) refuse(operation, R['collection-not-found'], 'not-found')
    if (state === D.inUse) throw new NativeOperationError(operation, 'conflict', null, R['collection-in-use'])
    if (state === D.invalid) refuse(operation, COLLECTION_INPUT_REASONS['collection-id-invalid'])
    throw error
  }
  if (deleted.id !== id) throw unreadable(operation)
  return { id }
}

/**
 * The Manager delete: refused while any product row or retained product
 * version refers to the collection, because those foreign
 * keys are ON DELETE SET NULL. The check runs under 207209, so no product
 * writer can add a reference before this transaction ends.
 */
export async function deleteCollectionNative(provider: ConnectionProvider, principal: OwnerPrincipal, id: number, options: SessionOptions = {}): Promise<{ id: number }> {
  const operation = COLLECTION_DELETE_OPERATION
  requireOwner(operation, principal)
  if (!isCollectionId(id)) refuse(operation, COLLECTION_INPUT_REASONS['collection-id-invalid'])
  return withTransaction(provider, operation, capped(operation, async (tx) => {
    // Where the reviewed delete is installed (040-collection-delete.sql), it is the only path, and it checks the owner
    // and the live session, locked, before 207209 in the same transaction. So 207209 is not taken here first (the 001
    // deadlock rule).
    const { installed } = await one(tx, operation, S.deleteDefinerInstalled)
    if (typeof installed !== 'boolean') throw unreadable(operation)
    if (installed) {
      // The restore fence at the Manager's generation first (040's hold, installed with the delete), then
      // the delete re-takes the owner and session FOR SHARE it already holds (never a wait).
      if (typeof options.sessionId !== 'string' || !SESSION_ID_PATTERN.test(options.sessionId)) throw new NativeOperationError(operation, 'forbidden')
      await holdSession(tx, operation, principal, options)
      return deleteByDefiner(tx, operation, principal, id, options.sessionId)
    }
    await lockCatalogWrites(tx, operation)
    // The edit locks before the collection row, as in Payload (see the rename); a refusal rolls this back.
    await run(tx, operation, S.deleteEditLocks, [id])
    const current = await run(tx, operation, S.lockMainForDelete, [id])
    if (current.length === 0) refuse(operation, R['collection-not-found'], 'not-found')
    const { referenced } = await one(tx, operation, S.referenced, [id])
    if (typeof referenced !== 'boolean') throw unreadable(operation)
    if (referenced) throw new NativeOperationError(operation, 'conflict', null, R['collection-in-use'])
    await run(tx, operation, S.deleteVersions, [id])
    const deleted = await run(tx, operation, S.deleteMain, [id])
    if (deleted.length !== 1) throw unreadable(operation)
    return { id }
  }))
}
