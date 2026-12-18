// Delivery eligibility on scripted connections: refusals, statements and sanitization.
import { describe, expect, it, vi } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { isLiveReference } from '../../../cms/store-mode'
import { NativeOperationError } from '../../security/native-error'
import { parseMediaRequest, type MediaRequest } from './delivery-rules'
import {
  OWNER_PREVIEW_MEDIA_SQL, PUBLIC_MEDIA_SQL, readMediaEligibilityNative, readOwnerPreviewMediaNative, readPublicMediaNative, type MediaDeliverySettings,
} from './eligibility'

const principal = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 1 })!
const OPEN: MediaDeliverySettings = { storefront: false, publicCatalogueEnabled: true, fixtureCatalogue: false }

/** A connection that answers each statement with the next scripted rows (or throws them), recording what was sent. */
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

const mediaRow = (patch: Record<string, unknown> = {}) => ({ filename: 'a.jpg', mime_type: 'image/jpeg', prefix: '', object_key: null, ...patch })

const candidate = (patch: Record<string, unknown> = {}, media: Record<string, unknown> = {}) => ({
  id: 41, status: 'published', slug: 'bague-fictive', stableId: 'DEMO-CMS-1', collection: 3, scene: 2, primaryMedia: 9, priceMinor: '120000', pricingMethod: 'fixed',
  customPriceMinor: null, customPriceReason: null, calculatedPriceMinor: null, calculatedActivation: null, currency: 'EUR', nameFr: 'Bague', descriptionFr: 'Texte',
  nameAr: 'خاتم', descriptionAr: 'نص', sceneKey: 'rings', collectionKeyed: true, images: [{ media: 9, order: 1, altFr: 'Photo', altAr: 'صورة' }],
  media: { id: 9, owner: 41, filename: 'a.jpg', mimeType: 'image/png', prefix: '', objectKey: null, width: '800', height: '600', ...media },
  ...patch,
})
const publicRow = (candidates: unknown[], currency: unknown = 'EUR') => ({ store_currency: currency, candidates: JSON.stringify(candidates) })

const request = (rawId: string, preview: string | null = null, size: string | null = null): MediaRequest => parseMediaRequest(rawId, { preview, size })

describe('delivery eligibility', () => {
  it('answers the absent cases of the route without any statement', async () => {
    const { db, sent } = scripted()
    const cases: [MediaRequest, OwnerPrincipal | null, MediaDeliverySettings][] = [
      [request('0'), principal, OPEN], [request('abc', '1'), principal, OPEN],
      // The storefront never serves the owner preview, with or without a principal.
      [request('9', '1'), principal, { ...OPEN, storefront: true }], [request('9', '1', 'thumb'), null, { ...OPEN, storefront: true }],
      // No principal: the route's null session.
      [request('9', '1'), null, OPEN],
      // The public catalogue closed, or the fixture as its source.
      [request('9'), null, { ...OPEN, publicCatalogueEnabled: false }], [request('9'), principal, { ...OPEN, fixtureCatalogue: true }],
      // Ids no serial key can hold.
      [request('2147483648'), null, OPEN], [request('2147483648', '1'), principal, OPEN], [request('9007199254740991', '1'), principal, OPEN],
    ]
    for (const [parsed, who, settings] of cases) {
      expect(await readMediaEligibilityNative(db, parsed, who, settings), JSON.stringify(parsed)).toStrictEqual({ kind: 'absent' })
    }
    expect(await readMediaEligibilityNative(db, { kind: 'bogus' } as unknown as MediaRequest, principal, OPEN)).toStrictEqual({ kind: 'absent' })
    expect(sent).toEqual([])
  })

  it('refuses a value that is not an owner principal before any statement: forbidden directly, absent through the dispatcher', async () => {
    const { db, sent } = scripted()
    const forged = [
      { kind: 'owner', userId: 1 }, Object.freeze({ kind: 'owner', userId: 0 }), Object.freeze({ kind: 'editor', userId: 1 }),
      { collection: 'users', role: 'owner', active: true, id: 1 }, 'owner', 1, undefined, null,
    ]
    for (const value of forged) {
      const error = await readOwnerPreviewMediaNative(db, value as OwnerPrincipal, 9).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error).toMatchObject({ category: 'forbidden', sqlState: null })
      // Through the dispatcher, as the route answers a request without an owner session: 404, not 503.
      expect(await readMediaEligibilityNative(db, request('9', '1'), value as OwnerPrincipal, OPEN), JSON.stringify(value)).toStrictEqual({ kind: 'absent' })
      expect(await readMediaEligibilityNative(db, request('9', '1'), async () => value as OwnerPrincipal, OPEN)).toStrictEqual({ kind: 'absent' })
    }
    expect(sent).toEqual([])
  })

  it('asks a principal provider only for an owner preview outside storefront identity, once, and lets its failure through', async () => {
    const provider = vi.fn(async () => principal)
    for (const [parsed, settings] of [[request('9'), OPEN], [request('0', '1'), OPEN], [request('9', '1'), { ...OPEN, storefront: true }], [request('9', '1', 'thumb'), { ...OPEN, storefront: true }]] as const) {
      // The public read finds no scripted answer and fails; what matters is that no session was asked for.
      await readMediaEligibilityNative(scripted().db, parsed, provider, settings).catch(() => undefined)
    }
    expect(provider).not.toHaveBeenCalled()
    const { db, sent } = scripted([mediaRow()])
    expect(await readMediaEligibilityNative(db, request('9', '1'), provider, OPEN)).toMatchObject({ kind: 'eligible', mode: 'owner-preview' })
    expect(provider).toHaveBeenCalledOnce()
    expect(sent).toEqual([{ text: OWNER_PREVIEW_MEDIA_SQL, values: [9] }])
    const failing = scripted()
    await expect(readMediaEligibilityNative(failing.db, request('9', '1'), async () => { throw new Error('session store down') }, OPEN)).rejects.toThrow('session store down')
    expect(failing.sent).toEqual([])
    // A synchronous provider works too.
    expect(await readMediaEligibilityNative(scripted([mediaRow()]).db, request('9', '1'), () => principal, OPEN)).toMatchObject({ kind: 'eligible' })
  })

  it('carries ?size=thumb into the owner-preview decision only', async () => {
    expect(await readMediaEligibilityNative(scripted([mediaRow()]).db, request('9', '1', 'thumb'), principal, OPEN)).toMatchObject({ mode: 'owner-preview', thumbnail: true })
    expect(await readMediaEligibilityNative(scripted([mediaRow()]).db, request('9', '1'), principal, OPEN)).toMatchObject({ mode: 'owner-preview', thumbnail: false })
    expect(await readMediaEligibilityNative(scripted([publicRow([candidate()])]).db, request('9', null, 'thumb'), principal, OPEN)).toMatchObject({ mode: 'public', thumbnail: false })
    expect(await readOwnerPreviewMediaNative(scripted([mediaRow()]).db, principal, 9, { thumbnail: true })).toMatchObject({ thumbnail: true })
    expect(await readOwnerPreviewMediaNative(scripted([mediaRow()]).db, principal, 9)).toMatchObject({ thumbnail: false })
  })

  it('refuses settings that are not three booleans before any statement', async () => {
    const { db, sent } = scripted()
    const bad = [null, undefined, {}, { ...OPEN, storefront: 'false' }, { ...OPEN, publicCatalogueEnabled: 'true' }, { ...OPEN, fixtureCatalogue: 1 }, { storefront: false, publicCatalogueEnabled: true }]
    for (const settings of bad) {
      for (const read of [() => readPublicMediaNative(db, 9, settings as MediaDeliverySettings), () => readMediaEligibilityNative(db, request('9'), null, settings as MediaDeliverySettings)]) {
        await expect(read()).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
      }
    }
    await expect(readMediaEligibilityNative(db, null as unknown as MediaRequest, null, OPEN)).rejects.toMatchObject({ category: 'unavailable' })
    // The optional first-photo rule is 'stored' or 'payload', nothing else.
    for (const firstPhotoRule of [null, '', 'Payload', 'manager', true, 1]) {
      const settings = { ...OPEN, firstPhotoRule } as unknown as MediaDeliverySettings
      await expect(readPublicMediaNative(db, 9, settings)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
      await expect(readMediaEligibilityNative(db, request('9', '1'), principal, settings)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
    expect(sent).toEqual([])
  })

  it('the first-photo rule decides an empty first photo row; the default is the stored rule', async () => {
    const emptyFirst = candidate({ images: [{ media: null, order: 0, altFr: 'x', altAr: 'y' }, { media: 9, order: 1, altFr: 'Photo', altAr: 'صورة' }] })
    const eligible = { kind: 'eligible', mode: 'public', filename: 'a.jpg', contentType: 'image/png', thumbnail: false }
    expect(await readPublicMediaNative(scripted([publicRow([emptyFirst])]).db, 9, OPEN)).toStrictEqual({ kind: 'absent' })
    expect(await readPublicMediaNative(scripted([publicRow([emptyFirst])]).db, 9, { ...OPEN, firstPhotoRule: 'stored' })).toStrictEqual({ kind: 'absent' })
    expect(await readPublicMediaNative(scripted([publicRow([emptyFirst])]).db, 9, { ...OPEN, firstPhotoRule: 'payload' })).toStrictEqual(eligible)
    expect(await readMediaEligibilityNative(scripted([publicRow([emptyFirst])]).db, request('9'), null, { ...OPEN, firstPhotoRule: 'payload' })).toStrictEqual(eligible)
    // The owner preview does not depend on photo rows, whatever the rule.
    expect(await readMediaEligibilityNative(scripted([mediaRow()]).db, request('9', '1'), principal, { ...OPEN, firstPhotoRule: 'payload' })).toMatchObject({ kind: 'eligible', mode: 'owner-preview' })
  })

  it('the reference rule decides as the catalogue does; the demonstration\'s by default, a live storefront\'s own when passed', async () => {
    const eligible = { kind: 'eligible', mode: 'public', filename: 'a.jpg', contentType: 'image/png', thumbnail: false }
    const read = (row: unknown, settings: MediaDeliverySettings) => readPublicMediaNative(scripted([publicRow([row])]).db, 9, settings)
    const LIVE: MediaDeliverySettings = { ...OPEN, storefront: true, references: isLiveReference }
    const live = candidate({ stableId: 'LIVE-run-A' })
    // The default: DEMO-CMS-… only.
    expect(await read(candidate(), OPEN)).toStrictEqual(eligible)
    expect(await read(live, OPEN)).toStrictEqual({ kind: 'absent' })
    // A live storefront: its live references only; a demonstration reference's photo is not served.
    expect(await read(live, LIVE)).toStrictEqual(eligible)
    expect(await readMediaEligibilityNative(scripted([publicRow([live])]).db, request('9'), null, LIVE)).toStrictEqual(eligible)
    for (const stableId of ['DEMO-CMS-1', 'XY-DEMO-7', 'demo-x', '', null, ' LIVE-A', 'LIVE-A ', 'a'.repeat(65)]) {
      expect(await read(candidate({ stableId }), LIVE), String(stableId)).toStrictEqual({ kind: 'absent' })
    }
    // Every other condition still applies to a live reference (here: unpublished).
    expect(await read(candidate({ stableId: 'LIVE-run-A', status: 'draft' }), LIVE)).toStrictEqual({ kind: 'absent' })
    // A rule that is not a function is refused before any statement.
    const { db, sent } = scripted()
    for (const references of [null, 'live', true, 1, {}]) {
      await expect(readPublicMediaNative(db, 9, { ...OPEN, references } as unknown as MediaDeliverySettings)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
    }
    expect(sent).toEqual([])
  })

  it('owner preview: one constant statement, the id bound, and the route\'s stored-row checks', async () => {
    const { db, sent } = scripted([mediaRow()], [], [mediaRow({ prefix: 'p' })], [mediaRow({ object_key: 'k' })], [mediaRow({ filename: '../a.jpg' })], [mediaRow({ mime_type: 'image/gif' })], [mediaRow({ filename: null })])
    expect(await readOwnerPreviewMediaNative(db, principal, 9)).toStrictEqual({ kind: 'eligible', mode: 'owner-preview', filename: 'a.jpg', contentType: 'image/jpeg', thumbnail: false })
    for (let i = 0; i < 6; i++) expect(await readOwnerPreviewMediaNative(db, principal, 9)).toStrictEqual({ kind: 'absent' })
    expect(sent.length).toBe(7)
    for (const statement of sent) expect(statement).toEqual({ text: OWNER_PREVIEW_MEDIA_SQL, values: [9] })
  })

  it('owner preview: a row that breaks a reading rule refuses the read', async () => {
    for (const rows of [[mediaRow(), mediaRow()], [mediaRow({ filename: 7 })], [mediaRow({ prefix: false })], [mediaRow({ mime_type: ['image/jpeg'] })], [null], ['row']]) {
      const { db } = scripted(rows)
      await expect(readOwnerPreviewMediaNative(db, principal, 9)).rejects.toMatchObject({ category: 'unreadable', operation: 'media.owner-preview' })
    }
  })

  it('public: one constant statement, the id bound, eligible only for a listed photo', async () => {
    const { db, sent } = scripted([publicRow([candidate()])], [publicRow([])], [publicRow([candidate({ slug: 'Bad' })])], [publicRow([candidate({}, { owner: 40 })])],
      [publicRow([candidate({ primaryMedia: 10 }, { id: 10 })])], [publicRow([candidate({}, { prefix: 'p' })])], [publicRow([candidate({}, { mimeType: 'image/gif' })])])
    expect(await readPublicMediaNative(db, 9, OPEN)).toStrictEqual({ kind: 'eligible', mode: 'public', filename: 'a.jpg', contentType: 'image/png', thumbnail: false })
    for (let i = 0; i < 6; i++) expect(await readPublicMediaNative(db, 9, OPEN)).toStrictEqual({ kind: 'absent' })
    for (const statement of sent) expect(statement).toEqual({ text: PUBLIC_MEDIA_SQL, values: [9] })
    expect(sent.length).toBe(7)
  })

  it('public: an unknown store currency refuses the read, as the catalogue does, even when nothing is listed', async () => {
    for (const currency of [null, 'GBP', 'eur', 7]) {
      for (const candidates of [[], [candidate()]]) {
        const { db } = scripted([publicRow(candidates, currency)])
        await expect(readPublicMediaNative(db, 9, OPEN)).rejects.toMatchObject({ category: 'unreadable', operation: 'media.public', sqlState: null })
      }
    }
    for (const currency of ['EUR', 'USD', 'AED', 'DZD']) {
      const { db } = scripted([publicRow([candidate({ currency })], currency)])
      expect(await readPublicMediaNative(db, 9, OPEN)).toMatchObject({ kind: 'eligible' })
    }
  })

  it('public: malformed results refuse the read', async () => {
    for (const rows of [[], [publicRow([]), publicRow([])], [{ store_currency: 'EUR', candidates: '{' }], [{ store_currency: 'EUR', candidates: null }],
      [{ store_currency: 'EUR', candidates: JSON.stringify([{ ...candidate(), extra: 1 }]) }]]) {
      const { db } = scripted(rows)
      await expect(readPublicMediaNative(db, 9, OPEN)).rejects.toMatchObject({ category: 'unreadable', operation: 'media.public' })
    }
  })

  it('keeps nothing between calls: the next read reflects the next answer (revocation)', async () => {
    const { db } = scripted([publicRow([candidate()])], [publicRow([candidate({ status: 'draft' })])], [publicRow([])], [mediaRow()], [])
    expect(await readMediaEligibilityNative(db, request('9'), null, OPEN)).toMatchObject({ kind: 'eligible' })
    expect(await readMediaEligibilityNative(db, request('9'), null, OPEN)).toStrictEqual({ kind: 'absent' })
    expect(await readMediaEligibilityNative(db, request('9'), null, OPEN)).toStrictEqual({ kind: 'absent' })
    expect(await readMediaEligibilityNative(db, request('9', '1'), principal, OPEN)).toMatchObject({ kind: 'eligible' })
    expect(await readMediaEligibilityNative(db, request('9', '1'), principal, OPEN)).toStrictEqual({ kind: 'absent' })
  })

  it('reports a driver failure as unavailable with only a valid SQLSTATE: no message, SQL, value or path', async () => {
    const secret = 'TEST06_SYNTHETIC_SECRET' // gitleaks:allow (a synthetic marker; the test checks it is never echoed)
    const driver = Object.assign(new Error(`permission denied for table jewelry_media: SELECT filename FROM public.jewelry_media WHERE id = $1 params: ${secret} /srv/media/${secret}.jpg`), { code: '42501', detail: secret })
    for (const read of [
      (db: Queryable) => readOwnerPreviewMediaNative(db, principal, 9),
      (db: Queryable) => readPublicMediaNative(db, 9, OPEN),
      (db: Queryable) => readMediaEligibilityNative(db, request('9', '1'), principal, OPEN),
    ]) {
      const { db } = scripted(driver)
      const error = await read(db).catch((caught: unknown) => caught) as NativeOperationError
      expect(error).toBeInstanceOf(NativeOperationError)
      expect(error.category).toBe('unavailable')
      expect(error.sqlState).toBe('42501')
      expect(error.cause).toBeUndefined()
      for (const text of [error.message, String(error), JSON.stringify(error)]) {
        expect(text).not.toMatch(/TEST06_SYNTHETIC_SECRET|jewelry_media|select|from|permission|\/srv|\.jpg|42501 /i)
      }
      // The stack holds this module's own frames (`selectRows`, file names), never the driver's text.
      expect(error.stack ?? '').not.toMatch(/TEST06_SYNTHETIC_SECRET|jewelry_media|SELECT filename|permission denied|\/srv\//)
    }
    const { db } = scripted(Object.assign(new Error('x'), { code: 'not a sqlstate' }))
    await expect(readPublicMediaNative(db, 9, OPEN)).rejects.toMatchObject({ category: 'unavailable', sqlState: null })
  })

  it('names only the storefront\'s tables in the public statement, and only the media row in the preview statement', () => {
    const tables = (sql: string) => [...new Set([...sql.matchAll(/\bpublic\.(\w+)/g)].map((match) => match[1]))].sort()
    expect(tables(PUBLIC_MEDIA_SQL)).toEqual(['jewelry_collections', 'jewelry_media', 'jewelry_products', 'jewelry_products_images', 'jewelry_products_locales', 'jewelry_scenes', 'store_currency'])
    expect(tables(OWNER_PREVIEW_MEDIA_SQL)).toEqual(['jewelry_media'])
    // One bound value; no other placeholder.
    for (const sql of [PUBLIC_MEDIA_SQL, OWNER_PREVIEW_MEDIA_SQL]) expect([...sql.matchAll(/\$\d+/g)].map((match) => match[0]).every((placeholder) => placeholder === '$1')).toBe(true)
    expect(PUBLIC_MEDIA_SQL).not.toMatch(/users|_v\b|_jewelry_products_v|payload_|alt_fr FROM public\.jewelry_media/)
  })
})
