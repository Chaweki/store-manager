import { readFile } from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { collectionIdentifierError, parseCollectionCreate, parseCollectionUpdate, parseMoveProducts } from '@/cms/collection-input'
import { managerUnavailable, MOVE_ANSWERS, moveFailed, PUBLICATION_RULE_ANSWERS, RULE_ANSWERS, unconfirmedChange } from '@/cms/product-write-answers'
import { collectionProducts, summarizeCollections } from '@/lib/manager-collections'

import { collectionOutcome, deleteBlockedReason, recognizedCollectionMessages, sendCollectionRequest } from './collection-requests'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const hasId = (body: Record<string, unknown>) => typeof body.id === 'number'

// Every literal message the collection routes can answer with.
const sources = [
  'src/app/(manager)/manager/api/collections/route.ts',
  'src/app/(manager)/manager/api/collections/[id]/route.ts',
  'src/app/(manager)/manager/api/collections/[id]/products/route.ts',
  'src/cms/collection-input.ts',
  'src/cms/native-collection-writes.ts',
]
const patterns = [/\{ error: '([^']+)' \}/g, /jsonError\('([^']+)'/g, /OwnerFacingError\('([^']+)'\)/g, /(?:return|\?\?|:) '([A-Z][^']+)'/g, /failed', '([^']+)'/g]
// The one answer that must stay unrecognized, so the page states no outcome (an unknown commit).
const outcomeUnknown = 'The outcome of this change is unknown. Reload the page before trying again.'

describe('collection message list', () => {
  it('covers every message of the routes and rules', async () => {
    const found = new Set<string>()
    for (const source of sources) {
      const text = await readFile(path.join(root, source), 'utf8')
      for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.add(match[1])
    }
    expect(found.size).toBeGreaterThan(15)
    expect(found.has(outcomeUnknown)).toBe(true)
    expect([...found].filter((message) => message !== outcomeUnknown && !Object.hasOwn(recognizedCollectionMessages, message))).toEqual([])
  })

  it('states no outcome for an unknown commit, and a refusal for a write the database role may not run', () => {
    expect(Object.hasOwn(recognizedCollectionMessages, outcomeUnknown)).toBe(false)
    expect(collectionOutcome({ status: 503, body: { error: outcomeUnknown } }, hasId)).toEqual({ kind: 'uncertain' })
    expect(collectionOutcome({ status: 409, body: { error: 'Collection deletion is not enabled yet' } }, hasId)).toEqual({ kind: 'refused', message: 'La suppression des collections n’est pas encore activée : rien n’a été supprimé.' })
    expect(collectionOutcome({ status: 409, body: { error: 'Unable to save the collection. Please try again or contact support.' } }, hasId)).toEqual({ kind: 'refused', message: 'La collection n’a pas été enregistrée. Réessayez dans un instant.' })
    expect(collectionOutcome({ status: 503, body: { error: 'The Manager is temporarily unavailable. Please try again.' } }, hasId)).toEqual({ kind: 'refused', message: 'Le gestionnaire est momentanément indisponible. Réessayez dans un instant.' })
  })

  it('has no English left in its French copy', () => {
    for (const { message } of Object.values(recognizedCollectionMessages)) expect(message).not.toMatch(/\b(the|please|collection is|product|invalid)\b/i)
  })

  // The move route answers the native writer's refusals from this table. The product rules it shares with
  // the editor were never listed here: the move answers them with this list's generic refusal, as before. So
  // are the publication rules a published product's move meets (Payload's move answered them too).
  it('covers every move answer of the native writer', () => {
    const own = Object.entries(MOVE_ANSWERS).filter(([reason]) => !Object.hasOwn(RULE_ANSWERS, reason) && !Object.hasOwn(PUBLICATION_RULE_ANSWERS, reason)).map(([, [, message]]) => message)
    expect(own.length).toBeGreaterThan(5)
    expect(own.filter((message) => !Object.hasOwn(recognizedCollectionMessages, message))).toEqual([])
    for (const message of [managerUnavailable, moveFailed]) expect(Object.hasOwn(recognizedCollectionMessages, message), message).toBe(true)
  })

  it('never states a move the writer did not confirm', () => {
    expect(Object.hasOwn(recognizedCollectionMessages, unconfirmedChange)).toBe(false)
    expect(collectionOutcome({ status: 503, body: { error: unconfirmedChange } }, hasId)).toEqual({ kind: 'uncertain' })
  })
})

describe('collectionOutcome', () => {
  it('confirms only what the server states', () => {
    expect(collectionOutcome({ status: 201, body: { id: 4 } }, hasId)).toEqual({ kind: 'confirmed', body: { id: 4 } })
    expect(collectionOutcome({ status: 200, body: {} }, hasId)).toEqual({ kind: 'uncertain' })
    expect(collectionOutcome({ status: 200, body: { id: '4' } }, hasId)).toEqual({ kind: 'uncertain' })
    expect(collectionOutcome({ status: 200, body: null }, hasId)).toEqual({ kind: 'uncertain' })
    expect(collectionOutcome({ status: 200, body: [] }, hasId)).toEqual({ kind: 'uncertain' })
  })

  it.each([
    ['no response', null],
    ['502 page', { status: 502, body: null }],
    ['503 empty', { status: 503, body: {} }],
    ['500 unknown text', { status: 500, body: { error: 'insert into "jewelry_collections" -- secret-value' } }],
    ['a redirect that was not followed', { status: 304, body: null }],
  ])('states no outcome for %s', (_label, answer) => {
    expect(collectionOutcome(answer, hasId)).toEqual({ kind: 'uncertain' })
  })

  it('names the field of a refusal when it has one', () => {
    expect(collectionOutcome({ status: 400, body: { error: 'This identifier is already used by another collection' } }, hasId)).toEqual({ kind: 'refused', message: 'Cet identifiant est déjà utilisé. Choisissez-en un autre.', field: 'stableId' })
  })

  it('explains the pending draft refusal in French', () => {
    const outcome = collectionOutcome({ status: 400, body: { error: 'A published product with a pending draft cannot be moved. Publish or review its draft first.' } }, hasId)
    expect(outcome.kind === 'refused' && outcome.message).toContain('publierait un texte non approuvé')
  })

  it.each([[401, 'Votre session'], [403, 'refusée'], [404, 'introuvable'], [413, 'refusé ce changement'], [429, 'refusé ce changement']])('says a %s is a refusal even when its body is unreadable', (status, text) => {
    const outcome = collectionOutcome({ status: status as number, body: null }, hasId)
    expect(outcome.kind === 'refused' && outcome.message).toContain(text)
  })

  it.each(['constructor', '__proto__', 'select 1'])('never shows an unrecognized server text (%s)', (error) => {
    expect(collectionOutcome({ status: 400, body: { error } }, hasId)).toEqual({ kind: 'refused', message: 'Le serveur a refusé ce changement. Rechargez la page, puis réessayez.' })
  })
})

describe('sendCollectionRequest', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('claims neither outcome when the response is lost or unreadable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(sendCollectionRequest('/x', 'POST', {}, hasId)).resolves.toEqual({ kind: 'uncertain' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200 })))
    await expect(sendCollectionRequest('/x', 'POST', {}, hasId)).resolves.toEqual({ kind: 'uncertain' })
  })

  it('sends one JSON request, and no body for a delete', async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    await sendCollectionRequest('/x', 'DELETE', undefined, hasId)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('DELETE')
    expect(init.body).toBeUndefined()
  })
})

describe('collection input', () => {
  const valid = { nameFr: ' Héritage ', nameAr: ' الإرث ', stableId: 'heritage' }

  it('trims the names and defaults to a draft', () => {
    expect(parseCollectionCreate(valid)).toEqual({ nameFr: 'Héritage', nameAr: 'الإرث', stableId: 'heritage', publish: false })
    expect(parseCollectionCreate({ ...valid, publish: 'yes' })).toMatchObject({ publish: false })
    expect(parseCollectionCreate({ ...valid, publish: true })).toMatchObject({ publish: true })
  })

  it.each([
    [null, 'Send the collection as JSON'],
    [[], 'Send the collection as JSON'],
    [{ ...valid, nameFr: '  ' }, 'French collection name is required'],
    [{ ...valid, nameAr: '' }, 'Arabic collection name is required'],
    [{ ...valid, nameFr: 'x'.repeat(121) }, 'Collection names are limited to 120 characters'],
    [{ ...valid, stableId: 'Avec Espace' }, 'Use a lowercase identifier with hyphens (120 characters maximum)'],
    [{ ...valid, stableId: '' }, 'Use a lowercase identifier with hyphens (120 characters maximum)'],
    [{ ...valid, stableId: 'a'.repeat(121) }, 'Use a lowercase identifier with hyphens (120 characters maximum)'],
  ])('refuses %j', (body, message) => {
    expect(parseCollectionCreate(body)).toBe(message)
  })

  it('never lets an update change the identifier', () => {
    expect(parseCollectionUpdate({ nameFr: 'a', nameAr: 'b', stableId: 'other' })).toBe('Identifier cannot change')
    expect(parseCollectionUpdate({ nameFr: 'a', nameAr: 'b' })).toEqual({ nameFr: 'a', nameAr: 'b', publish: false })
  })

  it('accepts the form a proposed identifier takes', () => {
    expect(collectionIdentifierError('heritage-2026')).toBeNull()
    expect(collectionIdentifierError('-bad')).not.toBeNull()
  })

  it.each([
    [{}, 'Choose at least one product'],
    [{ productIds: [] }, 'Choose at least one product'],
    [{ productIds: Array.from({ length: 101 }, (_, index) => index + 1) }, 'Choose at most 100 products at once'],
    [{ productIds: [1, 'two'] }, 'A selected product no longer exists'],
    [{ productIds: [0] }, 'A selected product no longer exists'],
    [{ productIds: [1.5] }, 'A selected product no longer exists'],
  ])('refuses the move %j', (body, message) => {
    expect(parseMoveProducts(body)).toBe(message)
  })

  it('removes duplicates from a move', () => {
    expect(parseMoveProducts({ productIds: [3, 3, 4] })).toEqual([3, 4])
  })
})

describe('collection usage', () => {
  const latest = [
    { id: 1, name: 'Brouillon', slug: 'a', collection: 10, _status: 'draft' },
    { id: 2, name: 'Publié', slug: 'b', collection: 10, _status: 'published' },
    { id: 3, name: 'En attente, déplacé', slug: 'c', collection: 20, _status: 'draft' },
    { id: 4, name: 'En attente, sur place', slug: 'd', collection: 10, _status: 'draft' },
  ]
  const published = [{ id: 2, collection: 10 }, { id: 3, collection: 10 }, { id: 4, collection: 10 }]
  const products = collectionProducts(latest, published)

  it('tells a pending draft from a plain draft and a published product', () => {
    expect(products.map((product) => product.state)).toEqual(['draft', 'published', 'pending', 'pending'])
  })

  it('counts a product under its published collection too, as the delete guard does', () => {
    const [ten, twenty] = summarizeCollections([{ id: 10, name: 'Dix' }, { id: 20, name: 'Vingt' }], [{ id: 10, name: 'عشرة' }], products)
    expect(ten.products.map((product) => product.id)).toEqual([1, 2, 3, 4])
    expect(ten.publishedCount).toBe(3)
    expect(twenty.products.map((product) => product.id)).toEqual([3])
    expect(twenty.publishedCount).toBe(0)
    expect(ten.nameAr).toBe('عشرة')
  })

  // Saved versions keep a collection in use after its products moved away.
  it('marks a collection in use by saved versions only, and one with versions of no product', () => {
    const uses = new Map([
      [10, { products: [1, 2, 3, 4], orphanVersions: false }],
      [30, { products: [3, 5], orphanVersions: false }],
      [40, { products: [], orphanVersions: true }],
    ])
    const [ten, twenty, thirty, forty, fifty] = summarizeCollections([10, 20, 30, 40, 50].map((id) => ({ id, name: `C${id}` })), [], products, uses)
    expect([ten.historyCount, ten.inUse]).toEqual([0, true])
    // Collection 20 is product 3's current collection; nothing else refers to it.
    expect([twenty.products.length, twenty.historyCount, twenty.inUse]).toEqual([1, 0, true])
    expect([thirty.products.length, thirty.historyCount, thirty.inUse]).toEqual([0, 2, true])
    expect([forty.products.length, forty.historyCount, forty.inUse]).toEqual([0, 0, true])
    expect([fifty.products.length, fifty.historyCount, fifty.inUse]).toEqual([0, 0, false])
  })

  it('says why a delete is unavailable and what frees the collection, never a move', () => {
    const one = 'La collection sera libérée une fois ce bijou supprimé ; seul un brouillon jamais publié peut l’être.'
    const many = 'La collection sera libérée une fois ces bijoux supprimés ; seul un brouillon jamais publié peut l’être.'
    expect(deleteBlockedReason(1, 0)).toBe(`Impossible : 1 bijou l’utilise, brouillons compris. Même déplacé, il reste lié à cette collection par ses versions enregistrées. ${one}`)
    expect(deleteBlockedReason(3, 0)).toBe(`Impossible : 3 bijoux l’utilisent, brouillons compris. Même déplacés, ils restent liés à cette collection par leurs versions enregistrées. ${many}`)
    // Products tied only by history are counted too, so "ces bijoux" covers every product to delete.
    expect(deleteBlockedReason(1, 1)).toBe(`Impossible : 1 bijou l’utilise, brouillons compris, et 1 autre y reste lié. Même déplacés, ils restent liés à cette collection par leurs versions enregistrées. ${many}`)
    expect(deleteBlockedReason(3, 2)).toBe(`Impossible : 3 bijoux l’utilisent, brouillons compris, et 2 autres y restent liés. Même déplacés, ils restent liés à cette collection par leurs versions enregistrées. ${many}`)
    expect(deleteBlockedReason(0, 1)).toBe(`Impossible : 1 bijou reste lié à cette collection par ses versions enregistrées, même s’il n’en fait plus partie. ${one}`)
    expect(deleteBlockedReason(0, 2)).toBe(`Impossible : 2 bijoux restent liés à cette collection par leurs versions enregistrées, même s’ils n’en font plus partie. ${many}`)
    expect(deleteBlockedReason(0, 0)).toBe('Impossible : des versions enregistrées, sans bijou associé, utilisent encore cette collection. Le gestionnaire ne peut pas la libérer.')
    // The Manager's own wording for which products it can delete.
    expect(one).toContain('seul un brouillon jamais publié')
    for (const text of [deleteBlockedReason(1, 0), deleteBlockedReason(0, 1), deleteBlockedReason(0, 0), recognizedCollectionMessages['This collection is used by a product'].message]) {
      expect(text).not.toMatch(/Déplacez|réessayez|ne peut pas être supprimée/)
    }
  })
})
