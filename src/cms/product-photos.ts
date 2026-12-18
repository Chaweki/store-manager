import { relationshipId } from './catalog-model'

// The photos of a product: an ordered list whose first row is the primary photo.
// The rules that the Products collection's Payload hooks applied on every Payload write (`applyPhotoRules`,
// `claimPhotos`, `isPhotoReferenced`) were removed with the collection. The native writer applies them: its definers
// in database/v3/profile/ and src/writer/operations/lifecycle.ts name them as their source. What stays
// is the list's shape as stored or read, and its size limit.

export const maxProductPhotos = 10

export type PhotoRow = { id?: string | null; media: number; altFr: string | null; altAr: string | null }

const description = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null

/** The rows as stored or read; a row whose media is gone counts as absent. */
export function photoRows(value: unknown): PhotoRow[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((row: Record<string, unknown> | null) => {
    const media = relationshipId(row?.media)
    return media ? [{ ...(typeof row?.id === 'string' ? { id: row.id } : {}), media, altFr: description(row?.altFr), altAr: description(row?.altAr) }] : []
  })
}
