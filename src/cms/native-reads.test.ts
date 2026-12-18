// The native reads · the adapter on a scripted pool: the session it requires, the relations it fills in as Payload's
// depth-1 reads did, the two-step "never published" rule and the media library's settings. The equality with the
// former Payload reads was checked on a real database by an integration test that is not part of this repository.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { COLLECTION_DRAFT_LIST_SQL } from '@/server/modules/catalog/collection-list'
import { PRODUCT_LATEST_VERSIONS_SQL, PRODUCT_LIST_SQL } from '@/server/modules/catalog/product-list'
import { PRODUCT_PUBLISHED_SQL } from '@/server/modules/catalog/product-published'
import { PRODUCT_PUBLISHED_VERSION_SQL } from '@/server/modules/catalog/product-versions'
import { OWNER_MEDIA_LIBRARY_SQL, OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL } from '@/server/modules/jewelry-media/library'
import { OWNER_MEDIA_RECORDS_SQL } from '@/server/modules/jewelry-media/owner-media'
import { STORE_COLLECTION_EXISTS_SQL, STORE_COLLECTION_NAMES_PRESENT_SQL, STORE_COLLECTIONS_NAMED_SQL, STORE_COLLECTIONS_PUBLIC_SQL, STORE_FIRST_PUBLICATIONS_SQL } from '@/server/modules/store/collections'
import { STORE_CURRENCY_LOCK_SQL, STORE_CURRENCY_SQL } from '@/server/modules/store/currency'
import { STORE_SETTINGS_SQL } from '@/server/modules/store/settings'
import { STORE_SCENES_NEWEST_FIRST_SQL, STORE_SCENES_PUBLIC_SQL } from '@/server/modules/store/scenes'

import {
  NATIVE_READS_OPERATION, readCollectionExists, readLiveProductIds, readMediaLibrary, readPreviewCatalogRows, readProductNeverPublished, readStoreCurrency, readStoreCurrencyLocked,
  withDraftRelations, withSceneRelation, type NativeProduct, type NativeReadSession,
} from './native-reads'

const owner = { id: 7, collection: 'users', role: 'owner', active: true, email: 'owner@example.test' }

type Answer = readonly unknown[] | Error
function scripted(answers: Record<string, Answer | ((values: unknown[] | undefined) => Answer)>) {
  const sent: { text: string; values: unknown[] | undefined }[] = []
  const pool = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      sent.push({ text, values })
      const entry = answers[text]
      const answer = typeof entry === 'function' ? entry(values) : entry
      if (answer === undefined) throw new Error('unscripted statement')
      if (answer instanceof Error) throw answer
      return { rows: answer }
    }),
  }
  const session = (user: unknown = owner) => ({ db: pool, user }) as unknown as NativeReadSession
  return { session, sent }
}

const product = (patch: Partial<NativeProduct> = {}): NativeProduct => ({
  id: 41, stableId: 'DEMO-CMS-1', slug: 'bague-fictive', name: 'Bague fictive', description: 'Texte fictif.', collection: 3, scene: 2, sceneOrder: 0, primaryMedia: 9,
  images: [{ id: 'a', media: 9, altFr: 'Photo fictive', altAr: 'صورة' }, { id: 'b', media: 10, altFr: null, altAr: null }],
  priceMinor: 120_000, pricingMethod: 'fixed', customPriceMinor: null, customPriceReason: null, calculatedPriceMinor: null, calculatedActivation: null, currency: 'EUR',
  updatedAt: '2026-11-15T09:00:00.000Z', createdAt: '2026-11-14T09:00:00.000Z', _status: 'draft', ...patch,
})
const collectionRow = (id: number, name: string | null = `Collection ${id}`) => ({ id, stable_id: `collection-${id}`, has_locale: name !== null, name, updated_at: '2026-11-15T08:00:00.000Z', created_at: '2026-11-14T08:00:00.000Z', status: 'draft' })
const sceneRow = (id: number, key: string) => ({ id, scene_key: key })
const mediaRow = (id: number, patch: Record<string, unknown> = {}) => ({
  id, alt_fr: null, alt_ar: null, owner_product_id: 41, prefix: '', object_key: null, updated_at: '2026-11-15T07:00:00.000Z', created_at: '2026-11-15T07:00:00.000Z',
  filename: `p${id}.jpg`, mime_type: 'image/jpeg', filesize: '1000', width: '800', height: '600', focal_x: null, focal_y: null, ...patch,
})

afterEach(() => { vi.unstubAllEnvs() })

describe('native reads · the session', () => {
  it('refuses a user that is no active owner, and a session without a pool, before any statement', async () => {
    const { session, sent } = scripted({})
    for (const user of [null, {}, { ...owner, active: false }, { ...owner, role: 'editor' }, { ...owner, collection: 'admins' }, { ...owner, id: '7' }]) {
      await expect(readLiveProductIds(session(user)), JSON.stringify(user)).rejects.toMatchObject({ category: 'forbidden', operation: NATIVE_READS_OPERATION })
    }
    for (const db of [undefined, null]) {
      await expect(readStoreCurrency({ db, user: owner } as unknown as NativeReadSession)).rejects.toMatchObject({ category: 'unavailable', operation: NATIVE_READS_OPERATION })
    }
    expect(sent).toEqual([])
  })
})

describe('native reads · relations, as Payload populates them at depth 1 or more', () => {
  it('replaces each id by its record when found and keeps the bare id when not, in one read per kind', async () => {
    const { session, sent } = scripted({
      [COLLECTION_DRAFT_LIST_SQL]: [collectionRow(3), collectionRow(5)],
      [STORE_SCENES_NEWEST_FIRST_SQL]: [sceneRow(2, 'rings'), sceneRow(1, 'new-arrivals')],
      [OWNER_MEDIA_RECORDS_SQL]: [mediaRow(9)],
    })
    const [first, second] = await withDraftRelations(session(), [product(), product({ id: 42, collection: 8, scene: 6, primaryMedia: null, images: [{ id: 'c', media: 9, altFr: 'x', altAr: 'y' }] })], 'ar')
    expect(sent.map(({ text, values }) => [text, values])).toEqual([[COLLECTION_DRAFT_LIST_SQL, ['ar']], [STORE_SCENES_NEWEST_FIRST_SQL, undefined], [OWNER_MEDIA_RECORDS_SQL, [[9, 10]]]])
    expect(first.collection).toStrictEqual({ id: 3, stableId: 'collection-3', name: 'Collection 3', updatedAt: '2026-11-15T08:00:00.000Z', createdAt: '2026-11-14T08:00:00.000Z', _status: 'draft' })
    expect(first.scene).toStrictEqual({ id: 2, sceneKey: 'rings' })
    expect(first.primaryMedia).toMatchObject({ id: 9, filename: 'p9.jpg', width: 800, height: 600 })
    // Media 10 has no row: the bare id stays, as Payload leaves it.
    expect(first.images.map((image) => image.media)).toStrictEqual([first.primaryMedia, 10])
    expect(first.images[0]).toMatchObject({ id: 'a', altFr: 'Photo fictive', altAr: 'صورة' })
    // A collection without a latest version and an unknown scene stay ids; an unset relation stays null.
    expect(second).toMatchObject({ id: 42, collection: 8, scene: 6, primaryMedia: null })
    // Everything else is the depth-0 record, unchanged.
    expect({ ...first, collection: 3, scene: 2, primaryMedia: 9, images: [{ id: 'a', media: 9, altFr: 'Photo fictive', altAr: 'صورة' }, { id: 'b', media: 10, altFr: null, altAr: null }] }).toStrictEqual(product())
  })

  it('reads nothing a product does not name', async () => {
    const { session, sent } = scripted({})
    expect(await withDraftRelations(session(), [], 'fr')).toEqual([])
    const bare = product({ collection: null, scene: null, primaryMedia: null, images: [] })
    expect(await withDraftRelations(session(), [bare], 'fr')).toStrictEqual([bare])
    expect(sent).toEqual([])
  })

  it('fails as a whole when one of its reads fails, as the Payload read did', async () => {
    const { session } = scripted({ [COLLECTION_DRAFT_LIST_SQL]: [collectionRow(3)], [STORE_SCENES_NEWEST_FIRST_SQL]: [sceneRow(2, 'rings')], [OWNER_MEDIA_RECORDS_SQL]: Object.assign(new Error('x'), { code: '42501' }) })
    await expect(withDraftRelations(session(), [product()], 'fr')).rejects.toMatchObject({ category: 'unavailable', sqlState: '42501' })
  })

  it('fills in only the scene of a main row', async () => {
    const { session, sent } = scripted({ [STORE_SCENES_NEWEST_FIRST_SQL]: [sceneRow(2, 'rings')] })
    expect(await withSceneRelation(session(), product({ _status: 'published' }))).toStrictEqual({ ...product({ _status: 'published' }), scene: { id: 2, sceneKey: 'rings' } })
    expect(await withSceneRelation(session(), product({ scene: 4 }))).toMatchObject({ scene: 4, collection: 3, primaryMedia: 9 })
    expect(await withSceneRelation(session(), product({ scene: null }))).toMatchObject({ scene: null })
    expect(sent.map(({ text }) => text)).toEqual([STORE_SCENES_NEWEST_FIRST_SQL, STORE_SCENES_NEWEST_FIRST_SQL])
  })
})

describe('native reads · never published', () => {
  const mainRow = (status: string) => ({
    id: 41, stable_id: 'DEMO-CMS-1', slug: 'bague-fictive', has_locale: true, name: 'Bague fictive', description: 'Texte.', collection_id: 3, scene_id: 2, scene_order: '0',
    primary_media_id: 9, images: '[]', price_minor: '120000', pricing_method: 'fixed', custom_price_minor: null, custom_price_reason: null, calculated_price_minor: null,
    calculated_activation_id: null, currency: 'EUR', updated_at: '2026-11-15T09:00:00.000Z', created_at: '2026-11-14T09:00:00.000Z', status,
  })

  it('is false for an unknown or published product without a second statement, otherwise asks for a published version', async () => {
    for (const [rows, expected] of [[[], false], [[mainRow('published')], false]] as const) {
      const { session, sent } = scripted({ [PRODUCT_PUBLISHED_SQL]: rows })
      expect(await readProductNeverPublished(session(), 41)).toBe(expected)
      expect(sent).toEqual([{ text: PRODUCT_PUBLISHED_SQL, values: [41, 'fr'] }])
    }
    for (const published of [true, false]) {
      const { session, sent } = scripted({ [PRODUCT_PUBLISHED_SQL]: [mainRow('draft')], [PRODUCT_PUBLISHED_VERSION_SQL]: [{ published }] })
      expect(await readProductNeverPublished(session(), 41)).toBe(!published)
      expect(sent.map(({ text, values }) => [text, values])).toEqual([[PRODUCT_PUBLISHED_SQL, [41, 'fr']], [PRODUCT_PUBLISHED_VERSION_SQL, [41]]])
    }
  })
})

describe('native reads · the media library settings', () => {
  it('reads the public flag only with the catalogue open and the CMS as source, with the Manager catalogue\'s first-photo rule', async () => {
    const library = { media: '[]', uses: '[]', deleting: '[]', names: '[]' }
    const cases: [Record<string, string>, string][] = [
      [{ DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_CATALOG_SOURCE: 'cms' }, OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL],
      [{ DJS_PUBLIC_CATALOG_ENABLED: 'false', DJS_CATALOG_SOURCE: 'cms' }, OWNER_MEDIA_LIBRARY_SQL],
      [{ DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_CATALOG_SOURCE: 'fixture' }, OWNER_MEDIA_LIBRARY_SQL],
    ]
    for (const [env, sql] of cases) {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
      const { session, sent } = scripted({ [OWNER_MEDIA_LIBRARY_SQL]: [library], [OWNER_MEDIA_LIBRARY_WITH_PUBLIC_SQL]: [{ ...library, store_currency: 'EUR', candidates: '[]' }] })
      expect(await readMediaLibrary(session(), new Date('2026-11-15T10:00:00.000Z'))).toEqual([])
      expect(sent.map(({ text }) => text)).toEqual([sql])
    }
  })
})

describe('native reads · the move target and the currency lock', () => {
  it('answers whether the collection exists from its one statement, with the id bound', async () => {
    const { session, sent } = scripted({ [STORE_COLLECTION_EXISTS_SQL]: (values) => (values?.[0] === 3 ? [{ id: 3 }] : []) })
    expect(await readCollectionExists(session(), 3)).toBe(true)
    expect(await readCollectionExists(session(), 4)).toBe(false)
    expect(sent).toEqual([{ text: STORE_COLLECTION_EXISTS_SQL, values: [3] }, { text: STORE_COLLECTION_EXISTS_SQL, values: [4] }])
  })

  it('answers the lock from its one statement, without values', async () => {
    const { session, sent } = scripted({ [STORE_CURRENCY_LOCK_SQL]: [{ locked: true }] })
    expect(await readStoreCurrencyLocked(session())).toBe(true)
    expect(sent).toEqual([{ text: STORE_CURRENCY_LOCK_SQL, values: undefined }])
  })

  it('refuses a user that is no active owner before any statement', async () => {
    const { session, sent } = scripted({})
    for (const user of [null, { ...owner, active: false }, { ...owner, role: 'editor' }]) {
      await expect(readCollectionExists(session(user), 3)).rejects.toMatchObject({ category: 'forbidden', operation: NATIVE_READS_OPERATION })
      await expect(readStoreCurrencyLocked(session(user))).rejects.toMatchObject({ category: 'forbidden', operation: NATIVE_READS_OPERATION })
    }
    expect(sent).toEqual([])
  })
})

describe('native reads · the owner previews\' rows', () => {
  // A version row of the product lists (product-list.ts), in the locale the statement was asked for.
  const versionRow = (id: number, locale: unknown, primary: number | null) => ({
    id, stable_id: `DEMO-CMS-${id}`, slug: `bague-${id}`, has_locale: true, name: `${locale} ${id}`, description: 'Texte fictif.', collection_id: 3, scene_id: 2, scene_order: '0',
    primary_media_id: primary, images: JSON.stringify(primary === null ? [] : [{ id: 'a', media: primary, altFr: 'Photo', altAr: 'صورة' }, { id: 'b', media: 99, altFr: null, altAr: null }]),
    price_minor: '120000', pricing_method: 'fixed', custom_price_minor: null, custom_price_reason: null, calculated_price_minor: null, calculated_activation_id: null, currency: 'EUR',
    updated_at: '2026-11-16T09:00:00.000Z', created_at: '2026-11-16T08:00:00.000Z', status: 'draft',
  })
  const answers = {
    // The Arabic rows name another primary photo (19), so reading their primaries would show.
    [PRODUCT_LIST_SQL['created-desc']]: (values: unknown[] | undefined) => [versionRow(41, values?.[0], values?.[0] === 'ar' ? 19 : 9), versionRow(42, values?.[0], null)],
    [PRODUCT_LATEST_VERSIONS_SQL]: (values: unknown[] | undefined) => [versionRow(Number(values?.[1]), values?.[0], 9)],
    [STORE_SCENES_PUBLIC_SQL]: [sceneRow(2, 'new-arrivals')],
    [STORE_COLLECTIONS_PUBLIC_SQL]: [{ id: 3, stable_id: 'collection-3' }],
    // A database without profile file 21 (the collections view has no names): the preview reads the unnamed collections.
    [STORE_COLLECTION_NAMES_PRESENT_SQL]: [{ present: false }],
    [STORE_CURRENCY_SQL]: [{ id: 1, currency: 'EUR' }],
    // The saved store settings (fictional values).
    [STORE_SETTINGS_SQL]: [{ id: 1, name_fr: 'Maison Atlas fictive', name_ar: 'دار تجريبية', whatsapp: '+213555000001', enquiry_email: null, appointment_url: null, revision: 3 }],
    [OWNER_MEDIA_RECORDS_SQL]: (values: unknown[] | undefined) => (values?.[0] as number[]).map((id) => mediaRow(id)),
  }

  it('reads the store preview from every latest version in both locales, the scenes, collections and currency, then the primary photos only', async () => {
    const { session, sent } = scripted(answers)
    const rows = await readPreviewCatalogRows(session())
    expect(rows.frResult.map((each) => [each.id, each.name])).toEqual([[41, 'fr 41'], [42, 'fr 42']])
    expect(rows.arResult.map((each) => [each.id, each.name])).toEqual([[41, 'ar 41'], [42, 'ar 42']])
    expect(rows.scenesResult).toEqual([{ id: 2, sceneKey: 'new-arrivals' }])
    expect(rows.collectionsResult).toEqual([{ id: 3, stableId: 'collection-3' }])
    expect(rows.setting).toEqual({ currency: 'EUR' })
    expect(rows.storeSettings).toEqual({ nameFr: 'Maison Atlas fictive', nameAr: 'دار تجريبية', whatsapp: '+213555000001', enquiryEmail: null, appointmentUrl: null, revision: 3 })
    expect(rows.mediaResult.map((each) => [each.id, each.ownerProduct, each.filename, each.width, each.height])).toEqual([[9, 41, 'p9.jpg', 800, 600]])
    // The six reads start together, in this order (the store settings last); the media read follows once the French rows
    // are known.
    expect(sent.map((each) => [each.text, each.values])).toEqual([
      // First, whether profile file 21 is installed (no: the six reads follow, unchanged).
      [STORE_COLLECTION_NAMES_PRESENT_SQL, undefined],
      [PRODUCT_LIST_SQL['created-desc'], ['fr']], [PRODUCT_LIST_SQL['created-desc'], ['ar']], [STORE_SCENES_PUBLIC_SQL, undefined], [STORE_COLLECTIONS_PUBLIC_SQL, undefined], [STORE_CURRENCY_SQL, [2]],
      [STORE_SETTINGS_SQL, [2]],
      // The French rows' primary photos only: not the other image (99), not the Arabic rows' (19).
      [OWNER_MEDIA_RECORDS_SQL, [[9]]],
    ])
  })

  it('with profile file 21, reads the published collections with both names and the first publications in place of the keys', async () => {
    const { session, sent } = scripted({
      ...answers,
      [STORE_COLLECTION_NAMES_PRESENT_SQL]: [{ present: true }],
      [STORE_COLLECTIONS_NAMED_SQL]: [{ id: 3, stable_id: 'collection-3', name_fr: 'Collection fictive', name_ar: 'مجموعة خيالية' }],
      [STORE_FIRST_PUBLICATIONS_SQL]: [{ id: 41, first_published_at: '2026-12-01T10:00:00.000Z' }],
    })
    const rows = await readPreviewCatalogRows(session())
    expect(rows.collectionNames).toBe(true)
    expect(rows.collectionsResult).toEqual([{ id: 3, stableId: 'collection-3', nameFr: 'Collection fictive', nameAr: 'مجموعة خيالية' }])
    expect(rows.firstPublications).toEqual([{ id: 41, firstPublishedAt: '2026-12-01T10:00:00.000Z' }])
    expect(sent.some((each) => each.text === STORE_COLLECTIONS_PUBLIC_SQL)).toBe(false)
    expect(sent.find((each) => each.text === STORE_COLLECTIONS_NAMED_SQL)?.values).toEqual(['published'])
  })

  it('reads a product preview from that product\'s latest version, and no media statement without a primary photo', async () => {
    const { session, sent } = scripted({ ...answers, [PRODUCT_LATEST_VERSIONS_SQL]: (values: unknown[] | undefined) => [versionRow(Number(values?.[1]), values?.[0], null)] })
    const rows = await readPreviewCatalogRows(session(), 42)
    expect(rows.frResult.map((each) => each.id)).toEqual([42])
    expect(sent.filter((each) => each.text === PRODUCT_LATEST_VERSIONS_SQL).map((each) => each.values)).toEqual(expect.arrayContaining([['fr', 42], ['ar', 42]]))
    expect(sent.some((each) => each.text === PRODUCT_LIST_SQL['created-desc'] || each.text === OWNER_MEDIA_RECORDS_SQL)).toBe(false)
    expect(rows.mediaResult).toEqual([])
  })

  it('refuses a user that is no active owner before any statement, and fails as a whole when one read fails', async () => {
    const { session, sent } = scripted(answers)
    for (const user of [null, { ...owner, active: false }, { ...owner, role: 'editor' }]) {
      await expect(readPreviewCatalogRows(session(user))).rejects.toMatchObject({ category: 'forbidden', operation: NATIVE_READS_OPERATION })
    }
    expect(sent).toEqual([])
    const failing = scripted({ ...answers, [STORE_SCENES_PUBLIC_SQL]: Object.assign(new Error('permission denied for table jewelry_scenes'), { code: '42501' }) })
    await expect(readPreviewCatalogRows(failing.session())).rejects.toMatchObject({ category: 'unavailable', sqlState: '42501' })
  })
})
