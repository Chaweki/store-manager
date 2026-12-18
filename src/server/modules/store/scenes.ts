// Native reads of the scenes, without Payload.
//
// `readScenesNewestFirstNative` serves the Manager through src/cms/native-reads.ts;
// the public read serves the owner previews there (`readPreviewCatalogRows`).
//
// Scenes are public in Payload (`read: () => true`), so neither read takes a
// principal. Both return the two fields their consumers use, `id` and
// `sceneKey`, and differ only in order:
//
// - `readPublicScenesNative`, by id: the successor of the scenes statement of
//   the public reader (`SELECT id, scene_key AS "sceneKey" FROM
//   public.jewelry_scenes ORDER BY id`, src/cms/storefront-reader.ts) and of the
//   public catalogue's `find` on `jewelry-scenes` (src/cms/catalog.ts), which
//   only builds an id → sceneKey map.
// - `readScenesNewestFirstNative`, newest first: the successor of the product
//   editor's `find({ collection: 'jewelry-scenes', overrideAccess: false, user,
//   limit: 20 })`. Payload's default sort is `-createdAt`, and the editor lists
//   the scenes in that order. `id DESC` breaks a tie on `created_at`, which
//   Payload leaves to PostgreSQL. `limit: 20` is not reproduced: the unique
//   `scene_key` enum has five values, so the table holds at most five rows.
//
// The product editor does not always make that read: when the runtime identity
// (DJS_RUNTIME_IDENTITY) is 'manager' and the database mode (DJS_DATABASE_MODE)
// is 'local' or 'test', it skips it and lists no scene
// (src/app/(manager)/manager/[id]/edit/page.tsx, lines 30-31). That branch is
// the page's, not this module's: a later switch must decide what to do with it.
//
// Not read here:
// - `stable_id` and the timestamps: no reading consumer uses them;
// - `jewelry_scenes_rels` (`orderedProducts`): only the product write hook
//   maintains it, and no runtime read uses it. Payload's reads load it anyway,
//   and at the editor's default depth also load the products it points to.
//
// The enum is cast to text. One unreadable row refuses the whole result.

import type { Queryable } from '../../db/queryable'
import { distinctIds, positiveId, rowObject, selectRows, unreadable, type StoreRow } from './shared'

export const STORE_SCENES_PUBLIC_OPERATION = 'store.scenes.public'
export const STORE_SCENES_NEWEST_FIRST_OPERATION = 'store.scenes.newest-first'

export const STORE_SCENES_PUBLIC_SQL = `SELECT s.id,
  s.scene_key::text AS scene_key
FROM public.jewelry_scenes s
ORDER BY s.id`

export const STORE_SCENES_NEWEST_FIRST_SQL = `SELECT s.id,
  s.scene_key::text AS scene_key
FROM public.jewelry_scenes s
ORDER BY s.created_at DESC, s.id DESC`

export type SceneRecord = { readonly id: number; readonly sceneKey: string }

/** Maps one row of either scenes statement to a record, or throws a NativeOperationError. */
export function sceneFromRow(row: unknown, operation: string): SceneRecord {
  const { id, scene_key: sceneKey } = rowObject(row, operation)
  if (!positiveId(id) || typeof sceneKey !== 'string' || sceneKey.length === 0) throw unreadable(operation)
  return { id, sceneKey }
}

function scenesFromRows(rows: readonly StoreRow[], operation: string): SceneRecord[] {
  const scenes = distinctIds(operation, rows.map((row) => sceneFromRow(row, operation)))
  // `scene_key` is unique in the table; the public catalogue resolves a product's scene through it.
  if (new Set(scenes.map((scene) => scene.sceneKey)).size !== scenes.length) throw unreadable(operation)
  return scenes
}

/** Every scene, by id, for the public catalogue. No principal: the data is public. */
export async function readPublicScenesNative(db: Queryable): Promise<SceneRecord[]> {
  return scenesFromRows(await selectRows(db, STORE_SCENES_PUBLIC_OPERATION, STORE_SCENES_PUBLIC_SQL), STORE_SCENES_PUBLIC_OPERATION)
}

/** Every scene, newest first, in the order the product editor lists them. */
export async function readScenesNewestFirstNative(db: Queryable): Promise<SceneRecord[]> {
  return scenesFromRows(await selectRows(db, STORE_SCENES_NEWEST_FIRST_OPERATION, STORE_SCENES_NEWEST_FIRST_SQL), STORE_SCENES_NEWEST_FIRST_OPERATION)
}
