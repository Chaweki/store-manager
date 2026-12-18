import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { SAVE_PAIR_WINDOW_MS, isFirstRowOfSave, oneEntryPerSave, withArabicTexts, type VersionEntry } from './version-save-pairs'

const base = {
  _status: 'draft', updatedAt: '2026-12-13T10:00:00.120Z', createdAt: '2026-11-01T00:00:00.000Z', name: 'Bague Aurore', priceMinor: 437000,
  images: [{ id: 'row-1', media: 5, altFr: 'Bague', altAr: 'خاتم' }],
}

function entry(id: number, createdAt: string, version: Partial<typeof base> & Record<string, unknown> = {}, parent = 36): VersionEntry & { readonly label: string } {
  return { id, parent, createdAt, label: `v${id}`, version: { ...base, updatedAt: createdAt, ...version } as VersionEntry['version'] }
}

// One draft save: the French row, then the Arabic row 2 ms later, same content, its photo rows with their own ids.
const saveFirst = entry(181, '2026-12-13T10:00:00.118Z', { images: [{ id: 'row-a', media: 5, altFr: 'Bague', altAr: 'خاتم' }] })
const saveSecond = entry(182, '2026-12-13T10:00:00.120Z', { images: [{ id: 'row-b', media: 5, altFr: 'Bague', altAr: 'خاتم' }] })

describe('one entry per draft save, at display level only', () => {
  it('recognises the first row of a save by the next newer row of the same product', () => {
    expect(isFirstRowOfSave(saveFirst, saveSecond)).toBe(true)
  })

  it('keeps the save\'s outcome (the newer row) and leaves out its first row', () => {
    const older = entry(170, '2026-12-12T08:00:00.000Z', { name: 'Bague Aurore (ancienne)' })
    expect(oneEntryPerSave([saveSecond, saveFirst, older]).map((item) => item.label)).toEqual(['v182', 'v170'])
  })

  it('never hides a published row, a row of another product, or rows further apart than the window', () => {
    expect(isFirstRowOfSave(entry(181, saveFirst.createdAt, { _status: 'published' }), saveSecond)).toBe(false)
    expect(isFirstRowOfSave(saveFirst, entry(182, saveSecond.createdAt, { _status: 'published' }))).toBe(false)
    expect(isFirstRowOfSave(saveFirst, entry(182, saveSecond.createdAt, {}, 37))).toBe(false)
    const late = new Date(Date.parse(saveFirst.createdAt) + SAVE_PAIR_WINDOW_MS + 1).toISOString()
    expect(isFirstRowOfSave(saveFirst, entry(182, late))).toBe(false)
    expect(isFirstRowOfSave(saveSecond, saveFirst)).toBe(false)
  })

  it('never hides a row whose content differs in any field the read shows', () => {
    for (const change of [{ name: 'Autre' }, { priceMinor: 1 }, { images: [{ id: 'row-b', media: 6, altFr: 'Bague', altAr: 'خاتم' }] }, { images: [] }, { pricingMethod: 'custom' }]) {
      expect(isFirstRowOfSave(saveFirst, entry(182, saveSecond.createdAt, change)), JSON.stringify(change)).toBe(false)
    }
  })

  it('gives the same answer on every page: a page\'s first row is checked against the last row of the page before', () => {
    expect(oneEntryPerSave([saveFirst], saveSecond)).toEqual([])
    expect(oneEntryPerSave([saveFirst], null)).toEqual([saveFirst])
    expect(oneEntryPerSave([saveSecond], null)).toEqual([saveSecond])
  })

  it('compares the Arabic texts the history adds: two quick saves that differ in Arabic only stay two entries', () => {
    // Save A wrote 181 and 182; save B, 300 ms later, changed only the Arabic name and wrote 183 and 184. The French read
    // shows the four rows alike; with each row's Arabic, only each save's own first row is left out.
    const rows = [
      entry(184, '2026-12-13T10:00:00.420Z'), entry(183, '2026-12-13T10:00:00.418Z'),
      entry(182, '2026-12-13T10:00:00.120Z'), entry(181, '2026-12-13T10:00:00.118Z'),
    ]
    expect(oneEntryPerSave(rows).map((row) => row.id), 'French only: the two saves read as one').toEqual([184])
    const arabic = [184, 183, 182, 181].map((id) => ({ id, version: { name: id > 182 ? 'خاتم القمر' : 'خاتم', description: 'قطعة خيالية' } }))
    expect(oneEntryPerSave(withArabicTexts(rows, arabic)).map((row) => row.id)).toEqual([184, 182])
    // A row the Arabic read misses (written between the two reads) never pairs with one it holds.
    expect(oneEntryPerSave(withArabicTexts(rows, arabic.filter((row) => row.id !== 183))).map((row) => row.id)).toEqual([184, 183, 182])
  })

  it('changes nothing it is given: the rows and their order stay as read', () => {
    const rows = [saveSecond, saveFirst]
    const copy = JSON.parse(JSON.stringify(rows))
    oneEntryPerSave(rows)
    expect(rows).toEqual(copy)
  })

  it('leaves the versioning itself unchanged: the draft save still writes its two rows (the display rule touches no SQL file)', () => {
    // The database's draft save: the French version, then the Arabic version, in one transaction.
    const sql = readFileSync(path.join(process.cwd(), 'database/v3/profile/06-020-draft-move.sql'), 'utf8')
    const save = sql.slice(sql.indexOf('-- The French version: every form field'), sql.indexOf('-- T3/T5 after the last write'))
    expect(save.match(/public\.djs_editor_dm_version\(/g)).toHaveLength(2)
  })
})
