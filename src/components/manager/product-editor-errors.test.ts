import { readFile } from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DRAFT_SAVE_ANSWERS, managerUnavailable, productChanged, saveFailed, unconfirmedChange } from '@/cms/product-write-answers'

import { CALCULATED_PUBLICATION_REFUSAL } from './calculated-price-activation-contract'
import { lostResponseMessage, recognizedServerMessages, saveFailure } from './product-editor-errors'
import { saveProduct } from './product-editor-save'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

// Every literal message the draft editor and its supporting paths can answer with.
const sources = [
  'src/app/(manager)/manager/api/products/[id]/route.ts',
  'src/cms/input.ts',
  'src/cms/manager-route.ts',
  'src/cms/image-validation.ts',
  // product-photos.ts holds no photo hooks; the edit route answers with the native writer's refusals.
  'src/cms/product-photos.ts',
  'src/app/(manager)/manager/api/photos/route.ts',
  'src/app/(manager)/manager/api/photos/[id]/route.ts',
  // The native upload's answers (POST /manager/api/photos).
  'src/cms/native-photo-upload.ts',
]
const patterns = [/\{ error: '([^']+)' \}/g, /jsonError\('([^']+)'/g, /OwnerFacingError\('([^']+)'\)/g, /return '([A-Z][^']+)'/g, /(?:export )?const (?:invalidFields|duplicateSlug|unavailable|invalidImage|PHOTO_SAVE_FAILED|safeName|tooLarge|signIn) = '([^']+)'/g]
// The publication rules (product-readiness.ts) run on the publish route, which the product editor does not call.
const outsideTheEditor = /^Publishing requires /

describe('server message list', () => {
  it('covers every message of the edit route', async () => {
    const found = new Set<string>()
    for (const source of sources) {
      const text = await readFile(path.join(root, source), 'utf8')
      for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.add(match[1])
    }
    const expected = [...found].filter((message) => !outsideTheEditor.test(message))
    expect(expected.length).toBeGreaterThan(20)
    expect(expected.filter((message) => !Object.hasOwn(recognizedServerMessages, message))).toEqual([])
  })

  it('has no English left in its French copy', () => {
    for (const failure of Object.values(recognizedServerMessages)) expect(failure.message).not.toMatch(/\b(the|please|draft|product|invalid)\b/i)
  })

  // The edit route answers the native writer's refusals from this table.
  it('covers every answer of the native draft save', () => {
    const messages = Object.values(DRAFT_SAVE_ANSWERS).map(([, message]) => message)
    expect(messages.length).toBeGreaterThan(20)
    // The database's calculated-price guard was never listed for the editor (it answers the publication's text).
    expect(messages.filter((message) => !Object.hasOwn(recognizedServerMessages, message) && message !== CALCULATED_PUBLICATION_REFUSAL)).toEqual([])
    for (const message of [managerUnavailable, saveFailed, productChanged]) expect(Object.hasOwn(recognizedServerMessages, message), message).toBe(true)
  })

  it('never states an outcome the writer did not confirm', () => {
    expect(Object.hasOwn(recognizedServerMessages, unconfirmedChange)).toBe(false)
    expect(saveFailure(503, unconfirmedChange)).toEqual({ message: lostResponseMessage, uncertain: true })
  })
})

describe('saveFailure', () => {
  it('maps a recognized message and keeps its field', () => {
    expect(saveFailure(400, 'This URL identifier is already used by another product. Check the product list before trying again.')).toEqual({ message: 'Cette référence est déjà utilisée par un autre bijou. Vérifiez la liste des produits avant de réessayer.', field: 'slug' })
  })

  it.each([
    [400, 'duplicate key value violates unique constraint "products_slug_idx"'],
    [500, 'insert into "jewelry_products" values ($1) -- secret-value'],
    [500, { sql: 'select 1' }],
    [400, 'constructor'],
    [400, '__proto__'],
    [418, undefined],
  ])('never shows an unrecognized server answer (%s, %j)', (status, answer) => {
    const { message, field } = saveFailure(status, answer)
    expect(message).not.toContain(typeof answer === 'string' ? answer : 'select 1')
    expect(message).toMatch(/[éèà’]|Réessayez|Vérifiez/)
    expect(field).toBeUndefined()
  })

  it('answers each status in French when the message is unknown', () => {
    expect(saveFailure(401, 'x').message).toContain('session')
    expect(saveFailure(403, 'x').message).toContain('refusée')
    expect(saveFailure(404, 'x').message).toContain('introuvable')
    expect(saveFailure(400, 'x').message).toContain('Vérifiez vos saisies')
    expect(saveFailure(418, 'x').message).toContain('Vos saisies sont encore dans le formulaire')
  })

  it('states no outcome for an unknown 5xx, but does for the routes\' own failures', () => {
    for (const status of [500, 502, 503, 504]) expect(saveFailure(status, 'x')).toEqual({ message: lostResponseMessage, uncertain: true })
    expect(saveFailure(500, 'Unable to save the draft. Please try again or contact support.').uncertain).toBeUndefined()
  })
})

describe('saveProduct', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('calls the existing routes: POST to create, PUT to edit', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 7 }), { status: 201 }))
    vi.stubGlobal('fetch', fetcher)
    const body = new FormData()
    await expect(saveProduct(undefined, body)).resolves.toEqual({ ok: true, id: 7 })
    expect(fetcher).toHaveBeenLastCalledWith('/manager/api/products', { method: 'POST', credentials: 'same-origin', body })
    await saveProduct(7, body)
    expect(fetcher).toHaveBeenLastCalledWith('/manager/api/products/7', { method: 'PUT', credentials: 'same-origin', body })
  })

  it('claims neither outcome when the response is lost', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(saveProduct(undefined, new FormData())).resolves.toEqual({ ok: false, message: lostResponseMessage, uncertain: true })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })))
    await expect(saveProduct(undefined, new FormData())).resolves.toEqual({ ok: false, message: lostResponseMessage, uncertain: true })
  })

  it('sends the same serialized form for nonce issuance and the draft edit', async () => {
    vi.stubGlobal('window', { location: { origin: 'http://localhost' } })
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ nonce: 'single-use' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 7 }), { status: 200 }))
    vi.stubGlobal('fetch', fetcher)
    const form = new FormData()
    form.set('nameFr', 'Fiction')
    expect(await saveProduct(7, form, true)).toEqual({ ok: true, id: 7 })
    const issue = fetcher.mock.calls[0][1] as RequestInit
    const write = fetcher.mock.calls[1][1] as RequestInit
    expect(issue.method).toBe('PUT')
    expect(issue.body).toBe(write.body)
    expect((issue.headers as Record<string, string>)['content-type']).toBe((write.headers as Record<string, string>)['content-type'])
    expect((write.headers as Record<string, string>)['x-djs-nonce']).toBe('single-use')
  })

  it('reports no success without an identifier', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })))
    const outcome = await saveProduct(1, new FormData())
    expect(outcome).toEqual({ ok: false, message: lostResponseMessage, uncertain: true })
  })
})
