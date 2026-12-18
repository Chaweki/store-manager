// The owner media record and library on scripted connections.
import { describe, expect, it, vi } from 'vitest'

import { deletionHoldMs, photoState, type PhotoReference } from '@/cms/media-usage-model'

import { ownerPrincipalFrom, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import {
  DELETION_HOLD_MS, OWNER_MEDIA_LIBRARY_SQL, OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL, photoStateOf, readOwnerMediaLibraryNative, type NativePhotoReference, type OwnerMediaLibraryOptions,
} from './library'
import { OWNER_MEDIA_RECORD_SQL, OWNER_MEDIA_RECORDS_OPERATION, OWNER_MEDIA_RECORDS_SQL, readOwnerMediaRecordNative, readOwnerMediaRecordsNative } from './owner-media'

const principal = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 1 })!
const now = new Date('2026-11-13T12:00:00.000Z')
const CLOSED: OwnerMediaLibraryOptions = { now, publicCatalogueEnabled: false, fixtureCatalogue: false }
const OPEN: OwnerMediaLibraryOptions = { now, publicCatalogueEnabled: true, fixtureCatalogue: false }

function scripted(...answers: (readonly unknown[] | Error)[]) {
  const sent: { text: string; values: unknown[] | undefined }[] = []
  const db: Queryable = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      sent.push({ text, values })
      const answer = answers.shift()
      if (answer === undefined) throw new Error('no scripted answer')
      if (answer instanceof Error) throw answer
      return { rows: answer }
    }),
  }
  return { db, sent }
}

const recordRow = (patch: Record<string, unknown> = {}) => ({
  id: 9, alt_fr: 'Photo', alt_ar: null, owner_product_id: 41, prefix: '', object_key: null, updated_at: '2026-11-13T10:00:00.123Z', created_at: '2026-11-13T09:00:00.000Z',
  filename: 'a.jpg', mime_type: 'image/jpeg', filesize: '12345', width: '800', height: '600', focal_x: '50', focal_y: null, ...patch,
})

describe('owner media record', () => {
  it('maps the stored row to Payload\'s field names, numerics as Number(text)', async () => {
    const { db, sent } = scripted([recordRow()], [recordRow({ width: 'NaN', height: '-Infinity', filesize: '0.5', focal_x: '123456789012345678901234567890' })])
    expect(await readOwnerMediaRecordNative(db, principal, 9)).toStrictEqual({
      id: 9, altFr: 'Photo', altAr: null, ownerProduct: 41, prefix: '', _objectKey: null, updatedAt: '2026-11-13T10:00:00.123Z', createdAt: '2026-11-13T09:00:00.000Z',
      filename: 'a.jpg', mimeType: 'image/jpeg', filesize: 12345, width: 800, height: 600, focalX: 50, focalY: null,
    })
    const special = await readOwnerMediaRecordNative(db, principal, 9)
    expect(special).toMatchObject({ height: Number.NEGATIVE_INFINITY, filesize: 0.5, focalX: 1.2345678901234568e29 })
    expect(Number.isNaN(special!.width)).toBe(true)
    expect(sent).toEqual([{ text: OWNER_MEDIA_RECORD_SQL, values: [9] }, { text: OWNER_MEDIA_RECORD_SQL, values: [9] }])
  })

  it('is null for an unknown id, and for an id no key can hold without a statement', async () => {
    const { db, sent } = scripted([])
    expect(await readOwnerMediaRecordNative(db, principal, 9)).toBeNull()
    for (const id of [0, -1, 1.5, 2147483648, Number.NaN, '9' as unknown as number]) expect(await readOwnerMediaRecordNative(db, principal, id)).toBeNull()
    expect(sent.length).toBe(1)
  })

  it('refuses a non-principal before any statement, and an unreadable row', async () => {
    const { db, sent } = scripted()
    await expect(readOwnerMediaRecordNative(db, { kind: 'owner', userId: 1 } as unknown as OwnerPrincipal, 9)).rejects.toMatchObject({ category: 'forbidden' })
    expect(sent).toEqual([])
    for (const rows of [[recordRow({ width: '1e3' })], [recordRow({ created_at: '2026-11-13 09:00:00' })], [recordRow({ id: 10 })], [recordRow({ owner_product_id: 0 })], [recordRow(), recordRow()], [recordRow({ filesize: 12345 })]]) {
      await expect(readOwnerMediaRecordNative(scripted(rows).db, principal, 9)).rejects.toMatchObject({ category: 'unreadable', operation: 'media.owner-record' })
    }
    const failing = scripted(Object.assign(new Error('relation "jewelry_media" SELECT secret'), { code: '42P01' }))
    const error = await readOwnerMediaRecordNative(failing.db, principal, 9).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42P01', message: 'media.owner-record: unavailable' })
  })
})

const media = (id: number, patch: Record<string, unknown> = {}) => ({ id, filename: `p${id}.jpg`, createdAt: '2026-11-13T11:00:00.000Z', width: '800', height: '600', owner: null, ...patch })
const use = (mediaId: number, patch: Record<string, unknown> = {}) => ({ media: mediaId, product: 41, place: 'main', primary: true, altFr: null, altAr: null, productStatus: 'published', ...patch })
const libraryRow = (parts: { media?: unknown[]; uses?: unknown[]; deleting?: unknown[]; names?: unknown[]; currency?: unknown; candidates?: unknown[] } = {}) => ({
  media: JSON.stringify(parts.media ?? []), uses: JSON.stringify(parts.uses ?? []), deleting: JSON.stringify(parts.deleting ?? []), names: JSON.stringify(parts.names ?? []),
  store_currency: 'currency' in parts ? parts.currency : 'EUR', candidates: JSON.stringify(parts.candidates ?? []),
})
const candidate = (mediaId: number, product: number) => ({
  id: product, status: 'published', slug: 'bague', stableId: 'DEMO-CMS-1', collection: 3, scene: 2, primaryMedia: mediaId, priceMinor: '100', pricingMethod: null, customPriceMinor: null,
  customPriceReason: null, calculatedPriceMinor: null, calculatedActivation: null, currency: 'EUR', nameFr: 'a', descriptionFr: 'b', nameAr: 'c', descriptionAr: 'd', sceneKey: 'rings',
  collectionKeyed: true, images: [{ media: mediaId, order: 1, altFr: 'x', altAr: 'y' }],
  media: { id: mediaId, owner: product, filename: `p${mediaId}.jpg`, mimeType: 'image/jpeg', prefix: '', objectKey: null, width: '800', height: '600' },
})

describe('owner media library', () => {
  it('ports photoState exactly', () => {
    expect(DELETION_HOLD_MS).toBe(deletionHoldMs)
    const ref = (place: NativePhotoReference['place'], productPublished: boolean): NativePhotoReference => ({ product: 1, place, primary: false, productPublished, altFr: null, altAr: null })
    const referenceSets: NativePhotoReference[][] = [[], [ref('main', true)], [ref('main', false)], [ref('latest', true)], [ref('older', true)], [ref('older', false), ref('latest', false)], [ref('older', false)]]
    const ages = [0, deletionHoldMs - 1, deletionHoldMs, deletionHoldMs + 1, -5]
    let compared = 0
    for (const references of referenceSets) {
      for (const owner of [null, 7]) {
        for (const isPublic of [false, true]) {
          for (const deleting of [false, true]) {
            for (const age of ages) {
              for (const asDate of [false, true]) {
                const created = new Date(now.getTime() - age)
                const facts = { references, owner, createdAt: asDate ? created : created.toISOString(), isPublic, deleting }
                expect(photoStateOf(facts, now)).toBe(photoState({ ...facts, references: references as PhotoReference[] }, now))
                compared++
              }
            }
          }
        }
      }
    }
    expect(compared).toBe(7 * 2 * 2 * 2 * 5 * 2)
  })

  it('assembles the library as loadManagerMedia does', async () => {
    const { db, sent } = scripted([libraryRow({
      media: [media(3, { filename: null, width: null, height: 'NaN' }), media(2, { owner: 41 }), media(1, { createdAt: '2026-11-10T11:00:00.000Z' }), media(5), media(6), media(7)],
      uses: [use(2), use(2, { place: 'latest', primary: null, productStatus: null }), use(3, { product: null, place: 'older', primary: false, altFr: 'x', productStatus: null }), use(5, { productStatus: 'draft' })],
      deleting: ['7', '006', 'abc', ''],
      names: [{ product: 41, name: '  Bague  ' }, { product: 42, name: null }, { product: null, name: 'Orphan' }, { product: 41, name: ' ' }],
    })])
    const library = await readOwnerMediaLibraryNative(db, principal, CLOSED)
    expect(sent).toEqual([{ text: OWNER_MEDIA_LIBRARY_SQL, values: [] }])
    expect(library.map((photo) => [photo.id, photo.state])).toEqual([[3, 'history'], [2, 'published'], [1, 'unattached'], [5, 'draft'], [6, 'deleting'], [7, 'deleting']])
    const [three, two] = library
    expect(three).toMatchObject({ filename: 'Photo 3', width: null, owner: null, productNames: {} })
    expect(Number.isNaN(three.height)).toBe(true)
    // A version without its product: product 0, as Number(null) in Payload's read.
    expect(three.references).toStrictEqual([{ product: 0, place: 'older', primary: false, productPublished: false, altFr: 'x', altAr: null }])
    expect(two.references).toStrictEqual([
      { product: 41, place: 'main', primary: true, productPublished: true, altFr: null, altAr: null },
      { product: 41, place: 'latest', primary: false, productPublished: false, altFr: null, altAr: null },
    ])
    // The last row for a product wins; a blank name is 'Bijou sans nom'.
    expect(two.productNames).toStrictEqual({ 41: 'Bijou sans nom' })
    // '' maps to 0, which no photo has: only 6 ('006') and 7 are deleting.
    expect(library.find((photo) => photo.id === 5)).toMatchObject({ state: 'draft', productNames: { 41: 'Bijou sans nom' } })
  })

  it('computes the public flag only with the catalogue open and the CMS as source, and refuses an unknown store currency then', async () => {
    const parts = { media: [media(9), media(10)], uses: [use(9), use(10, { primary: false })], candidates: [candidate(9, 41)] }
    const open = scripted([libraryRow(parts)])
    expect((await readOwnerMediaLibraryNative(open.db, principal, OPEN)).map((photo) => photo.state)).toEqual(['public', 'published'])
    expect(open.sent).toEqual([{ text: OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL, values: [] }])
    for (const options of [CLOSED, { ...OPEN, fixtureCatalogue: true }]) {
      const closed = scripted([libraryRow({ ...parts, currency: 'GBP' })])
      expect((await readOwnerMediaLibraryNative(closed.db, principal, options)).map((photo) => photo.state)).toEqual(['published', 'published'])
      expect(closed.sent[0].text).toBe(OWNER_MEDIA_LIBRARY_SQL)
    }
    for (const currency of [null, 'GBP']) {
      await expect(readOwnerMediaLibraryNative(scripted([libraryRow({ ...parts, currency })]).db, principal, OPEN)).rejects.toMatchObject({ category: 'unreadable', operation: 'media.owner-library' })
    }
  })

  it('refuses a non-principal and invalid options before any statement, and malformed results', async () => {
    const { db, sent } = scripted()
    await expect(readOwnerMediaLibraryNative(db, Object.freeze({ kind: 'owner', userId: -1 }) as unknown as OwnerPrincipal, CLOSED)).rejects.toMatchObject({ category: 'forbidden' })
    for (const options of [null, {}, { ...CLOSED, now: '2026-11-13' }, { ...CLOSED, now: new Date(Number.NaN) }, { ...CLOSED, publicCatalogueEnabled: 'false' }, { ...CLOSED, fixtureCatalogue: undefined },
      { ...CLOSED, firstPhotoRule: 'Payload' }, { ...CLOSED, firstPhotoRule: null }, { ...OPEN, firstPhotoRule: 'manager' }]) {
      await expect(readOwnerMediaLibraryNative(db, principal, options as OwnerMediaLibraryOptions)).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: 'media.owner-library' })
    }
    expect(sent).toEqual([])
    for (const row of [
      { ...libraryRow(), media: '{' }, { ...libraryRow(), uses: null }, libraryRow({ media: [media(1), media(1)] }), libraryRow({ media: [{ ...media(1), extra: 1 }] }),
      libraryRow({ uses: [use(1, { place: 'other' })] }), libraryRow({ uses: [use(1, { primary: 'true' })] }), libraryRow({ deleting: [7] }), libraryRow({ names: [{ product: 1 }] }),
      libraryRow({ media: [media(1, { createdAt: 'yesterday' })] }), libraryRow({ media: [media(1, { width: 800 })] }),
    ]) {
      await expect(readOwnerMediaLibraryNative(scripted([row]).db, principal, CLOSED)).rejects.toMatchObject({ category: 'unreadable' })
    }
    await expect(readOwnerMediaLibraryNative(scripted([]).db, principal, CLOSED)).rejects.toMatchObject({ category: 'unreadable' })
  })

  it('reads the tables loadManagerMedia reads, and no user or session table', () => {
    const tables = (sql: string) => [...new Set([...sql.matchAll(/\bpublic\.(\w+)/g)].map((match) => match[1]))].sort()
    expect(tables(OWNER_MEDIA_LIBRARY_SQL)).toEqual(['_jewelry_products_v', '_jewelry_products_v_locales', '_jewelry_products_v_version_images', 'jewelry_media', 'jewelry_products', 'jewelry_products_images', 'payload_kv'])
    expect(tables(OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL)).toEqual(['_jewelry_products_v', '_jewelry_products_v_locales', '_jewelry_products_v_version_images', 'jewelry_collections', 'jewelry_media',
      'jewelry_products', 'jewelry_products_images', 'jewelry_products_locales', 'jewelry_scenes', 'payload_kv', 'store_currency'])
    for (const sql of [OWNER_MEDIA_LIBRARY_SQL, OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL, OWNER_MEDIA_RECORD_SQL]) expect(sql).not.toMatch(/\busers\b|sessions/)
  })
})

describe('native reads · the library\'s first-photo rule and the media records of several ids', () => {
  it('applies the first-photo rule the caller names to the public flag, the stored row by default', async () => {
    // The first stored photo row has no media: the storefront's rule lists nothing, the Manager catalogue's skips the row.
    const emptyFirst = { ...candidate(9, 41), images: [{ media: null, order: 1, altFr: null, altAr: null }, { media: 9, order: 2, altFr: 'x', altAr: 'y' }] }
    const parts = { media: [media(9)], uses: [use(9)], candidates: [emptyFirst] }
    const state = async (options: OwnerMediaLibraryOptions) => (await readOwnerMediaLibraryNative(scripted([libraryRow(parts)]).db, principal, options))[0].state
    expect(await state(OPEN)).toBe('published')
    expect(await state({ ...OPEN, firstPhotoRule: 'stored' })).toBe('published')
    expect(await state({ ...OPEN, firstPhotoRule: 'payload' })).toBe('public')
    // The rule changes nothing while the catalogue is closed.
    expect(await state({ ...CLOSED, firstPhotoRule: 'payload' })).toBe('published')
  })

  it('reads the records of several ids in one statement, distinct and ascending, with the same mapping', async () => {
    const { db, sent } = scripted([recordRow({ id: 3 }), recordRow({ id: 9, filename: null, width: null })])
    const records = await readOwnerMediaRecordsNative(db, principal, [9, 3, 9, 12])
    expect(sent).toEqual([{ text: OWNER_MEDIA_RECORDS_SQL, values: [[3, 9, 12]] }])
    expect([...records.keys()]).toEqual([3, 9])
    expect(records.get(3)).toStrictEqual(await readOwnerMediaRecordNative(scripted([recordRow({ id: 3 })]).db, principal, 3))
    expect(records.get(9)).toMatchObject({ id: 9, filename: null, width: null, height: 600 })
    // An id without a row is absent, as an unknown id is null for the single read.
    expect(records.has(12)).toBe(false)
    expect(OWNER_MEDIA_RECORDS_SQL).toContain('m.id = ANY($1::integer[])')
    expect(OWNER_MEDIA_RECORDS_SQL.replace(/WHERE[\s\S]*$/, '')).toBe(OWNER_MEDIA_RECORD_SQL.replace(/WHERE[\s\S]*$/, ''))
  })

  it('sends nothing for no id, and refuses a forged principal or an id no key can hold before any statement', async () => {
    const { db, sent } = scripted()
    expect((await readOwnerMediaRecordsNative(db, principal, [])).size).toBe(0)
    await expect(readOwnerMediaRecordsNative(db, { kind: 'owner', userId: 1 } as unknown as OwnerPrincipal, [9])).rejects.toMatchObject({ category: 'forbidden', operation: OWNER_MEDIA_RECORDS_OPERATION })
    for (const ids of [[0], [-1], [1.5], [2147483648], [Number.NaN], ['9'], [9, null], null, undefined, '9']) {
      await expect(readOwnerMediaRecordsNative(db, principal, ids as never), JSON.stringify(ids)).rejects.toMatchObject({ category: 'invalid', sqlState: null, operation: OWNER_MEDIA_RECORDS_OPERATION })
    }
    expect(sent).toEqual([])
  })

  it('refuses an unreadable, unrequested, repeated or unordered row, and sanitizes a driver failure', async () => {
    for (const rows of [[recordRow({ id: 9, width: '1e3' })], [recordRow({ id: 10 })], [recordRow({ id: 9 }), recordRow({ id: 9 })], [recordRow({ id: 9 }), recordRow({ id: 3 })]]) {
      await expect(readOwnerMediaRecordsNative(scripted(rows).db, principal, [3, 9]), JSON.stringify(rows).slice(0, 80)).rejects.toMatchObject({ category: 'unreadable', operation: OWNER_MEDIA_RECORDS_OPERATION })
    }
    const failing = scripted(Object.assign(new Error('permission denied for table jewelry_media secret.jpg'), { code: '42501', severity: 'ERROR' }))
    const error = await readOwnerMediaRecordsNative(failing.db, principal, [9]).catch((caught: unknown) => caught) as NativeOperationError
    expect(error).toMatchObject({ category: 'unavailable', sqlState: '42501', message: `${OWNER_MEDIA_RECORDS_OPERATION}: unavailable` })
    for (const text of [error.message, JSON.stringify(error), error.stack ?? '']) expect(text).not.toMatch(/jewelry_media|secret|permission/)
  })
})
