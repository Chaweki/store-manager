// The demo seed's rows, without Payload.
//
// `scripts/seed.ts` ran, through Payload 3.90.2's Local API (overrideAccess):
// - for each collection of src/data/products.ts not yet present (by `stableId`):
//   `payload.create({ locale: 'fr', data: { stableId, name: <fr>, _status: 'published' } })`, then
//   `payload.update({ id, locale: 'ar', data: { name: <ar> } })` (draft unset: a publication);
// - for each scene of src/data/scenes.ts but `promotions`, not yet present (by `sceneKey`):
//   `payload.create({ data: { stableId: 'scene-<key>', sceneKey, orderedProducts: [] } })`.
// `jewelry-collections` has drafts (`versions: { drafts: true }`, no hook); `jewelry-scenes` has no versions, and its
// hooks change nothing on a create (beforeOperation locks on update and delete; beforeChange checks only an existing
// document). This module writes the rows those calls wrote, in their order, with the rules
// src/server/modules/collections/collection-writes.ts read from the installed source:
// - the create: the main row (`_status` 'published', one timestamp for `created_at` and `updated_at`) and its French
//   locale row, then a version copied from the main row (`version__status` 'published', `latest`);
// - the update (a publication): the main row takes the latest version as merge base (`stable_id`, `created_at`), a
//   new `updated_at`; its locale rows are replaced by the merged names (French, then Arabic); then a version copied from
//   the main row; `latest` is cleared on the older version; nothing to prune (`maxPerDoc` 100);
// - `snapshot` and `published_locale` stay NULL, as Payload left them for these calls;
// - a scene: one row (`stable_id`, `scene_key`, timestamps), no relation row.
// Timestamps strictly increase within a run (a millisecond apart at least); they differ from Payload's by the clock,
// which a comparison with Payload's rows must leave out.
//
// The client is injected and its transaction is the caller's: scripts/seed.ts runs the whole seed in one transaction,
// the test runs it in one it rolls back. Idempotent: what exists is left as it is.
import { collections } from '../src/data/products'
import { scenes } from '../src/data/scenes'
import type { Queryable } from '../src/server/db/queryable'

type SeedClient = Queryable
type Row = Record<string, unknown>

export type SeedResult = { readonly collections: readonly string[]; readonly scenes: readonly string[] }

export const SEED_SQL = Object.freeze({
  collectionExists: 'SELECT EXISTS (SELECT 1 FROM public.jewelry_collections WHERE stable_id = $1) AS present',
  insertCollection: `INSERT INTO public.jewelry_collections (stable_id, updated_at, created_at, _status)
VALUES ($1, $2::timestamptz, $2::timestamptz, 'published') RETURNING id`,
  insertCollectionLocale: 'INSERT INTO public.jewelry_collections_locales (name, _locale, _parent_id) VALUES ($1, $2::public._locales, $3)',
  // A version copied from the main row: $1 collection, $2 the version row's created_at = updated_at.
  insertVersionFromMain: `INSERT INTO public._jewelry_collections_v
  (parent_id, version_stable_id, version_updated_at, version_created_at, version__status, created_at, updated_at, latest)
SELECT m.id, m.stable_id, m.updated_at, m.created_at, 'published', $2::timestamptz, $2::timestamptz, true
FROM public.jewelry_collections m WHERE m.id = $1 RETURNING id`,
  insertVersionLocale: 'INSERT INTO public._jewelry_collections_v_locales (version_name, _locale, _parent_id) VALUES ($1, $2::public._locales, $3)',
  latestVersion: `SELECT id FROM public._jewelry_collections_v WHERE parent_id = $1 AND latest = true ORDER BY updated_at DESC, id DESC LIMIT 1`,
  versionNames: 'SELECT _locale::text AS locale, version_name AS name FROM public._jewelry_collections_v_locales WHERE _parent_id = $1 ORDER BY id',
  publishFromVersion: `UPDATE public.jewelry_collections m
SET stable_id = b.version_stable_id, created_at = b.version_created_at, updated_at = $2::timestamptz, _status = 'published'
FROM public._jewelry_collections_v b WHERE m.id = $1 AND b.id = $3 AND b.parent_id = $1 RETURNING m.id`,
  deleteCollectionLocales: 'DELETE FROM public.jewelry_collections_locales WHERE _parent_id = $1',
  clearOlderLatest: `UPDATE public._jewelry_collections_v SET latest = false
WHERE parent_id = $1 AND id <> $2 AND updated_at < $3::timestamptz AND latest IS DISTINCT FROM false`,
  sceneExists: 'SELECT EXISTS (SELECT 1 FROM public.jewelry_scenes WHERE scene_key = $1::public.enum_jewelry_scenes_scene_key) AS present',
  insertScene: `INSERT INTO public.jewelry_scenes (stable_id, scene_key, updated_at, created_at)
VALUES ($1, $2::public.enum_jewelry_scenes_scene_key, $3::timestamptz, $3::timestamptz)`,
})

/** Timestamps a millisecond apart at least, in ISO form (timestamp(3) keeps milliseconds). */
export function seedClock(): () => string {
  let last = 0
  return () => {
    last = Math.max(Date.now(), last + 1)
    return new Date(last).toISOString()
  }
}

async function one(client: SeedClient, text: string, values: unknown[]): Promise<Row> {
  const rows = (await client.query(text, values)).rows
  if (rows.length !== 1) throw new Error('The seed expected exactly one row')
  return rows[0] as Row
}

async function idOf(client: SeedClient, text: string, values: unknown[]): Promise<number> {
  const id = (await one(client, text, values)).id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('The seed read an unexpected id')
  return id
}

async function present(client: SeedClient, text: string, value: string): Promise<boolean> {
  const answer = (await one(client, text, [value])).present
  if (typeof answer !== 'boolean') throw new Error('The seed read an unexpected answer')
  return answer
}

/** A version copied from the main row, its locale rows, and `latest` cleared on the older versions. */
async function versionFromMain(client: SeedClient, collection: number, names: ReadonlyArray<readonly [string, string]>, now: () => string): Promise<void> {
  const stamp = now()
  const version = await idOf(client, SEED_SQL.insertVersionFromMain, [collection, stamp])
  for (const [locale, name] of names) await client.query(SEED_SQL.insertVersionLocale, [name, locale, version])
  await client.query(SEED_SQL.clearOlderLatest, [collection, version, stamp])
}

/** Writes the missing demo collections and scenes; returns the stable ids and scene keys it created. */
export async function seedCatalog(client: SeedClient, now: () => string = seedClock()): Promise<SeedResult> {
  const created: { collections: string[]; scenes: string[] } = { collections: [], scenes: [] }
  for (const collection of collections) {
    if (await present(client, SEED_SQL.collectionExists, collection.id)) continue
    // payload.create({ locale: 'fr', data: { stableId, name: fr, _status: 'published' } })
    const id = await idOf(client, SEED_SQL.insertCollection, [collection.id, now()])
    await client.query(SEED_SQL.insertCollectionLocale, [collection.name.fr, 'fr', id])
    await versionFromMain(client, id, [['fr', collection.name.fr]], now)
    // payload.update({ id, locale: 'ar', data: { name: ar } }): a publication merged from the latest version.
    const base = await idOf(client, SEED_SQL.latestVersion, [id])
    const names = new Map<string, string>()
    for (const row of (await client.query(SEED_SQL.versionNames, [base])).rows as Row[]) names.set(String(row.locale), String(row.name))
    names.set('ar', collection.name.ar)
    if ((await client.query(SEED_SQL.publishFromVersion, [id, now(), base])).rows.length !== 1) throw new Error('The seed could not publish a collection')
    await client.query(SEED_SQL.deleteCollectionLocales, [id])
    for (const [locale, name] of names) await client.query(SEED_SQL.insertCollectionLocale, [name, locale, id])
    await versionFromMain(client, id, [...names], now)
    created.collections.push(collection.id)
  }
  for (const scene of scenes) {
    if (await present(client, SEED_SQL.sceneExists, scene.id)) continue
    await client.query(SEED_SQL.insertScene, [`scene-${scene.id}`, scene.id, now()])
    created.scenes.push(scene.id)
  }
  return created
}
