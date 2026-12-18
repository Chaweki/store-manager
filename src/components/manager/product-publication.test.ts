import { readFile } from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DELETE_ANSWERS, deleteFailed, managerUnavailable, PUBLICATION_ANSWERS, publicationFailed, unconfirmedChange } from '@/cms/product-write-answers'

import { productDetailView } from './product-detail-view'
import { publicationOutcome, recognizedPublicationMessages, requestDraftDelete, requestPublication } from './product-publication'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

// Every literal message the publish route can answer with. The former Payload Products collection and
// product-delete.ts, whose hooks gave the other messages of the list, are removed.
const sources = [
  'src/app/(manager)/manager/api/products/[id]/publish/route.ts',
  'src/cms/manager-route.ts',
  'src/cms/product-readiness.ts',
]
const patterns = [/\{ error: '([^']+)' \}/g, /jsonError\('([^']+)'/g, /OwnerFacingError\('([^']+)'\)/g, /return '(Publishing [^']+)'/g, /(?:export )?const (?:invalidFields|duplicateSlug|unavailable)\s*=\s*'([^']+)'/g, /'Manager product publication change failed', '([^']+)'/g]

describe('publish route message list', () => {
  it('covers every message of the route and the publication rules', async () => {
    const found = new Set<string>()
    for (const source of sources) {
      const text = await readFile(path.join(root, source), 'utf8')
      for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.add(match[1])
    }
    expect(found.size).toBeGreaterThan(10)
    expect([...found].filter((message) => !Object.hasOwn(recognizedPublicationMessages, message))).toEqual([])
  })

  it('still builds the four language rules this list names', async () => {
    const text = await readFile(path.join(root, 'src/cms/product-readiness.ts'), 'utf8')
    expect(text).toContain('`Publishing requires ${target} ${field}`')
    for (const target of ['fr', 'ar']) for (const field of ['name', 'description']) expect(Object.hasOwn(recognizedPublicationMessages, `Publishing requires ${target} ${field}`)).toBe(true)
  })

  it('has no English left in its French copy', () => {
    for (const { message } of Object.values(recognizedPublicationMessages)) expect(message).not.toMatch(/\b(the|please|draft|product|invalid|publishing)\b/i)
  })

  // The routes answer the native writer's refusals from these tables.
  it('covers every answer of the native publication and delete', () => {
    const messages = [...Object.values(PUBLICATION_ANSWERS), ...Object.values(DELETE_ANSWERS)].map(([, message]) => message)
    expect(messages.length).toBeGreaterThan(20)
    expect(messages.filter((message) => !Object.hasOwn(recognizedPublicationMessages, message))).toEqual([])
    for (const message of [managerUnavailable, publicationFailed, deleteFailed]) expect(Object.hasOwn(recognizedPublicationMessages, message), message).toBe(true)
    // A calculated-price publication is native; its refusal keeps the former hook's own text.
    expect(publicationOutcome('publish', { status: 400, body: { error: 'The calculated price is no longer approved for sale' } })).toMatchObject({ kind: 'refused', message: expect.stringContaining('prix calculé') })
  })

  it('never states an outcome the writer did not confirm', () => {
    expect(Object.hasOwn(recognizedPublicationMessages, unconfirmedChange)).toBe(false)
    expect(publicationOutcome('publish', { status: 503, body: { error: unconfirmedChange } })).toEqual({ kind: 'uncertain' })
    expect(publicationOutcome('hide', { status: 503, body: { error: unconfirmedChange } })).toEqual({ kind: 'uncertain' })
  })
})

describe('requestDraftDelete', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answer = (status: number, body: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })))

  it('confirms only the product that was asked for', async () => {
    answer(200, '{"id":7}')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'confirmed' })
    answer(200, '{"id":8}')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'uncertain' })
    answer(200, 'unreadable')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'uncertain' })
  })

  it('states a refusal in French, and no outcome for an unknown failure', async () => {
    answer(400, '{"error":"Only a never-published draft can be deleted"}')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'refused', message: 'Seul un brouillon jamais publié peut être supprimé.' })
    answer(500, '{"error":"Unable to delete the draft. Please try again or contact support."}')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'refused', message: 'Le brouillon n’a pas été supprimé. Réessayez dans un instant.' })
    answer(502, '<html>')
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'uncertain' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('lost') }))
    await expect(requestDraftDelete(7)).resolves.toEqual({ kind: 'uncertain' })
  })
})

describe('publicationOutcome', () => {
  it('confirms only the state that was asked for', () => {
    expect(publicationOutcome('publish', { status: 200, body: { status: 'published' } })).toEqual({ kind: 'confirmed' })
    expect(publicationOutcome('hide', { status: 200, body: { status: 'draft' } })).toEqual({ kind: 'confirmed' })
    expect(publicationOutcome('publish', { status: 200, body: { status: 'draft' } })).toEqual({ kind: 'uncertain' })
    expect(publicationOutcome('hide', { status: 200, body: { status: 'published' } })).toEqual({ kind: 'uncertain' })
  })

  it.each([
    ['no response', null],
    ['2xx unreadable', { status: 200, body: null }],
    ['2xx empty', { status: 200, body: {} }],
    ['2xx array', { status: 200, body: [] }],
    ['2xx with an error', { status: 200, body: { error: 'Invalid origin' } }],
    ['502 page', { status: 502, body: null }],
    ['503 empty', { status: 503, body: {} }],
    ['500 unknown text', { status: 500, body: { error: 'insert into "jewelry_products" -- secret-value' } }],
    ['a redirect that was not followed', { status: 304, body: null }],
  ])('states no outcome for %s', (_label, answer) => {
    expect(publicationOutcome('publish', answer)).toEqual({ kind: 'uncertain' })
  })

  it.each([
    [400, 'Publishing requires ar name', 'Ajoutez le nom en arabe pour publier ce bijou.', true],
    [401, 'Sign in as the owner', 'Votre session n’est plus valide. Reconnectez-vous, puis réessayez.', undefined],
    [404, 'Product not found', 'Ce bijou est introuvable : il a peut-être été supprimé. Revenez à la liste des produits.', undefined],
    [500, 'Unable to change the publication status. Please try again or contact support.', 'Le changement n’a pas été appliqué. Réessayez dans un instant.', undefined],
    [500, 'The Manager is temporarily unavailable. Please try again.', 'Le gestionnaire est momentanément indisponible. Réessayez dans un instant.', undefined],
  ])('maps a recognized refusal (%s, %s)', (status, error, message, editable) => {
    expect(publicationOutcome('publish', { status, body: { error } })).toEqual({ kind: 'refused', message, ...(editable ? { editable } : {}) })
  })

  it.each([
    [401, 'Votre session'],
    [403, 'refusée'],
    [404, 'introuvable'],
    [413, 'refusé ce changement'],
    [429, 'refusé ce changement'],
  ])('says a %s is a refusal even when its body is unreadable', (status, text) => {
    const outcome = publicationOutcome('hide', { status, body: null })
    expect(outcome.kind).toBe('refused')
    expect(outcome.kind === 'refused' && outcome.message).toContain(text)
  })

  it.each(['constructor', '__proto__', 'hasOwnProperty', 'select 1'])('never shows an unrecognized server text (%s)', (error) => {
    const outcome = publicationOutcome('publish', { status: 400, body: { error } })
    expect(outcome).toEqual({ kind: 'refused', message: 'Le serveur a refusé ce changement. Rechargez la page, puis réessayez.' })
  })
})

describe('requestPublication', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('sends the same request as before, once', async () => {
    const fetchMock = vi.fn(async () => Response.json({ status: 'published' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(requestPublication(7, 'publish')).resolves.toEqual({ kind: 'confirmed' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/manager/api/products/7/publish')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"action":"publish"}' })
  })

  it('claims neither outcome when the response is lost or unreadable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(requestPublication(7, 'hide')).resolves.toEqual({ kind: 'uncertain' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200 })))
    await expect(requestPublication(7, 'hide')).resolves.toEqual({ kind: 'uncertain' })
  })
})

describe('productDetailView', () => {
  const now = new Date('2026-10-30T12:00:00Z')
  const fr = {
    name: 'Bague fictive', description: 'Texte.', slug: 'bague-fictive', stableId: 'DEMO-CMS-1', priceMinor: 290050, currency: 'EUR',
    collection: { id: 1, name: 'Mariage' }, scene: { id: 2, sceneKey: 'new-arrivals' },
    primaryMedia: { id: 3, filename: 'a.jpg', width: 900, height: 900, altFr: 'Photo', altAr: 'صورة' },
    images: [{ media: { id: 3, filename: 'a.jpg', width: 900, height: 900 }, altFr: 'Photo', altAr: 'صورة' }],
    updatedAt: '2026-10-30T09:42:00Z', createdAt: '2026-10-29T09:31:00Z', _status: 'draft',
  }
  const ar = { name: 'خاتم', description: 'نص.' }

  it('states dates in Paris time, the exact price, and every check as done', () => {
    const view = productDetailView(9, fr, ar, null, now)
    expect(view.modified).toBe('aujourd’hui à 10:42')
    expect(view.created).toBe('Hier, 10:31')
    expect(view.priceLabel).toBe('2 900,50 €')
    expect(view.collectionName).toBe('Mariage')
    expect(view.checks.every((check) => check.done)).toBe(true)
  })

  it('offers the storefront only when visitors can read the product, at its published address', () => {
    expect(productDetailView(9, fr, ar, null, now).storefrontHref).toBeNull()
    expect(productDetailView(9, fr, ar, { ...fr, _status: 'draft' }, now).storefrontHref).toBeNull()
    const published = { ...fr, _status: 'published' }
    expect(productDetailView(9, published, ar, published, now).storefrontHref).toBe('/fr/vitrine/new-arrivals/bijou/bague-fictive')
    const moved = { ...fr, slug: 'bague-renommee', scene: { id: 5, sceneKey: 'rings' } }
    expect(productDetailView(9, moved, ar, published, now).storefrontHref, 'a pending draft has not moved the published page').toBe('/fr/vitrine/new-arrivals/bijou/bague-fictive')
  })

  it('reads a pending draft as published with changes, never as unpublished', () => {
    const published = { ...fr, _status: 'published' }
    const pending = productDetailView(9, { ...fr, description: 'Nouveau texte.' }, ar, published, now)
    expect(pending.status).toEqual({ kind: 'published-pending', missing: 0 })
    expect(pending.live).toBe(true)
    expect(productDetailView(9, published, ar, published, now).status.kind).toBe('published')
    expect(productDetailView(9, fr, ar, { ...fr, _status: 'draft' }, now).status.kind).toBe('draft')
    expect(productDetailView(9, { ...fr, priceMinor: null }, ar, { ...fr, _status: 'draft' }, now).status).toEqual({ kind: 'incomplete', missing: 1 })
  })

  it.each([
    ['Nom FR · AR', { ...fr, name: '  ' }, ar],
    ['Nom FR · AR', fr, { ...ar, name: '' }],
    ['Description FR · AR', fr, { ...ar, description: null }],
    ['Photo principale et alt FR · AR', { ...fr, images: [{ ...fr.images[0], altAr: ' ' }] }, ar],
    ['Photo principale et alt FR · AR', { ...fr, images: [{ ...fr.images[0], media: 3 }] }, ar],
    ['Collection et scène', { ...fr, scene: null }, ar],
    ['Prix de vente', { ...fr, priceMinor: null }, ar],
  ])('marks "%s" missing by the server\'s rule', (label, first, second) => {
    const missing = productDetailView(9, first, second, null, now).checks.filter((check) => !check.done).map((check) => check.label)
    expect(missing).toEqual([label])
  })

  it('never invents a value for an unavailable relation', () => {
    const view = productDetailView(9, { ...fr, collection: 1, scene: 2, primaryMedia: null, images: [] }, ar, null, now)
    expect(view.collectionName).toBeNull()
    expect(view.sceneName).toBeNull()
    expect(view.photo).toBeNull()
    expect(view.storefrontHref).toBeNull()
  })
})
