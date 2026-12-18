// One entry per save, at display level only. The database's two-version write is intentional; only its doubled
// entries in the history and the activity feed are folded here.
//
// A draft save writes two version rows in one transaction (`djs_editor_dm_save`, database/v3/profile/06-020-draft-move.sql):
// a French one, then an Arabic one that holds the same French/Arabic pair and every other field, dated a
// millisecond or more later. The history and « Activité récente » listed both. Here, and only for display, the older row
// of such a pair is left out, and the newer one, the save's outcome, stands for the save:
// - nothing is read differently, written, renumbered or deleted: every row stays in the database and in the read;
// - the entry kept is the one a restore of « this save » names, and its content is the hidden row's;
// - the rule needs only the next newer entry of the same product, so it gives the same answer on every page of the
//   history (the page's first entry is checked against the last entry of the page before).
//
// A row is hidden only when the next newer row of the same product is also a draft, was created at most
// SAVE_PAIR_WINDOW_MS later, and holds the same content as this read shows it (every field but the dates and the image
// rows' own ids). Two separate saves with the same content within a second also show once: they would show as the same
// entry twice. The read is French (locale 'fr'); the history page adds each row's Arabic name and description
// (withArabicTexts), so two saves under a second apart that differ in Arabic only stay two entries there. The dashboard's
// « Activité récente », a feed of dates rather than restorable states, compares the French read only.

/** The longest gap between the two rows of one draft save that still reads as one save. One transaction takes milliseconds. */
export const SAVE_PAIR_WINDOW_MS = 1000

/** The fields of a version the rule reads (ProductFieldsRecord, src/server/modules/catalog/shared.ts, by its shape). */
export type VersionFields = {
  readonly _status: string | null
  readonly updatedAt: string | null
  readonly createdAt: string | null
  readonly images: readonly { readonly id: string; readonly media: number | null; readonly altFr: string | null; readonly altAr: string | null }[]
}

/** A version row as the history reads it (src/server/modules/catalog/product-versions.ts), reduced to what the rule needs. */
export type VersionEntry = {
  readonly id: number
  readonly parent: number
  readonly createdAt: string
  readonly version: VersionFields
}

/** The content a version shows: every field but the dates, and the photos without their rows' own ids. */
function shownContent(version: VersionFields): string {
  const fields: Record<string, unknown> = { ...version, images: version.images.map(({ media, altFr, altAr }) => ({ media, altFr, altAr })) }
  delete fields.updatedAt
  delete fields.createdAt
  return JSON.stringify(fields)
}

/** True when `older` is the first row of the draft save whose second row is `newer`, the next newer row of the same product. */
export function isFirstRowOfSave(older: VersionEntry, newer: VersionEntry): boolean {
  if (older.parent !== newer.parent || newer.id <= older.id) return false
  if (older.version._status !== 'draft' || newer.version._status !== 'draft') return false
  const gap = Date.parse(newer.createdAt) - Date.parse(older.createdAt)
  if (!Number.isFinite(gap) || gap < 0 || gap > SAVE_PAIR_WINDOW_MS) return false
  return shownContent(older.version) === shownContent(newer.version)
}

/**
 * The entries with the Arabic name and description of each row, from the same rows read in Arabic, added to what the rule
 * compares. A row the Arabic read does not hold gets null, so it pairs only with a row in the same case.
 */
export function withArabicTexts<T extends VersionEntry>(entries: readonly T[], arabic: readonly { readonly id: number; readonly version: { readonly name?: string | null; readonly description?: string | null } }[]): T[] {
  const texts = new Map(arabic.map((row) => [row.id, { name: row.version.name ?? null, description: row.version.description ?? null }]))
  // The added field is compared, never read back: each entry keeps its own type.
  return entries.map((entry) => ({ ...entry, version: { ...entry.version, arabicTexts: texts.get(entry.id) ?? null } }) as T)
}

/**
 * The entries to show, newest first, from one product's entries newest first. `newerThanFirst`: the entry just newer
 * than `entries[0]` (the last entry of the page before), or null on the first page. The input is not changed.
 */
export function oneEntryPerSave<T extends VersionEntry>(entries: readonly T[], newerThanFirst: VersionEntry | null = null): T[] {
  return entries.filter((entry, index) => {
    const newer = index === 0 ? newerThanFirst : entries[index - 1]
    return newer === null || !isFirstRowOfSave(entry, newer)
  })
}
