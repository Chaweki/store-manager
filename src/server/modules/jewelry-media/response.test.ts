// The answer as data: statuses, headers, bodies, and when storage is read.
import { describe, expect, it, vi } from 'vitest'

import type { MediaEligibility, MediaFilename } from './delivery-rules'
import type { MediaObjectResult, MediaObjectStore } from './object-store'
import { DECISION_FAILED, PRIVATE_MEDIA_HEADERS, deliverMedia, mediaResponse, type MediaDecision } from './response'

const PRIVATE = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' }
const eligible = (mode: 'owner-preview' | 'public' = 'public', contentType = 'image/jpeg', thumbnail = false): MediaEligibility =>
  ({ kind: 'eligible', mode, filename: 'a.jpg' as MediaFilename, contentType, thumbnail } as MediaEligibility)
const found = (bytes = new Uint8Array([1, 2, 3])): MediaObjectResult => ({ kind: 'found', bytes })
const empty = (status: number) => ({ status, headers: PRIVATE, body: null })

function store(result: MediaObjectResult | (() => Promise<MediaObjectResult>)) {
  const read = vi.fn(async () => (typeof result === 'function' ? result() : result))
  return { store: { read } as MediaObjectStore, read }
}

describe('media response', () => {
  it('answers each decision and storage result as the route does', () => {
    expect(PRIVATE_MEDIA_HEADERS).toStrictEqual(PRIVATE)
    expect(mediaResponse({ kind: 'absent' }, null)).toStrictEqual(empty(404))
    expect(mediaResponse(DECISION_FAILED, null)).toStrictEqual(empty(503))
    expect(mediaResponse(eligible(), { kind: 'missing' })).toStrictEqual(empty(404))
    expect(mediaResponse(eligible(), { kind: 'failed' })).toStrictEqual(empty(503))
    for (const contentType of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(mediaResponse(eligible('public', contentType), found())).toStrictEqual({ status: 200, headers: { ...PRIVATE, 'Content-Type': contentType }, body: new Uint8Array([1, 2, 3]) })
    }
  })

  it('fails closed on anything it does not recognise', () => {
    expect(mediaResponse(eligible(), null)).toStrictEqual(empty(503))
    for (const contentType of ['image/gif', 'image/svg+xml', 'text/html', '']) expect(mediaResponse(eligible('public', contentType), found())).toStrictEqual(empty(404))
    for (const decision of [null, undefined, {}, { kind: 'served' }, 'eligible']) expect(mediaResponse(decision as unknown as MediaDecision, found())).toStrictEqual(empty(503))
    for (const object of [{ kind: 'present' }, {}, 'found', { kind: 'found', bytes: 'abc' }, { kind: 'found', bytes: [1, 2] }]) {
      expect(mediaResponse(eligible(), object as unknown as MediaObjectResult)).toStrictEqual(empty(503))
    }
  })

  it('copies the bytes, and returns frozen answers with their own headers', () => {
    const source = new Uint8Array([9, 9])
    const answer = mediaResponse(eligible(), found(source))
    source[0] = 0
    expect([...answer.body!]).toEqual([9, 9])
    expect(Object.isFrozen(answer)).toBe(true)
    expect(Object.isFrozen(answer.headers)).toBe(true)
    expect(answer.headers).not.toBe(PRIVATE_MEDIA_HEADERS)
  })

  it('makes a private photo, a missing file, an unknown id and an invalid id the same 404', async () => {
    const answers = [
      await deliverMedia({ decide: async () => ({ kind: 'absent' }), store: store(found()).store }),
      await deliverMedia({ decide: async () => eligible(), store: store({ kind: 'missing' }).store }),
      mediaResponse({ kind: 'absent' }, null),
    ]
    for (const answer of answers) expect(answer).toStrictEqual(empty(404))
  })

  it('reads storage only for an eligible decision with a whitelisted type', async () => {
    for (const decide of [async () => ({ kind: 'absent' }) as MediaEligibility, async () => { throw new Error('database down: SELECT secret') }, async () => eligible('public', 'image/gif'),
      async () => null as unknown as MediaEligibility]) {
      const { store: refused, read } = store(found())
      const answer = await deliverMedia({ decide, store: refused })
      expect(read).not.toHaveBeenCalled()
      expect([404, 503]).toContain(answer.status)
      expect(answer.body).toBeNull()
    }
    const { store: served, read } = store(found())
    expect((await deliverMedia({ decide: async () => eligible(), store: served })).status).toBe(200)
    expect(read).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledWith('a.jpg')
  })

  it('answers 503 for a throwing decision or store, and never throws itself', async () => {
    expect(await deliverMedia({ decide: async () => { throw new Error('x') }, store: store(found()).store })).toStrictEqual(empty(503))
    expect(await deliverMedia({ decide: async () => eligible(), store: store(async () => { throw new Error('disk') }).store })).toStrictEqual(empty(503))
    expect(await deliverMedia({ decide: () => { throw new Error('sync') }, store: store(found()).store })).toStrictEqual(empty(503))
  })

  it('applies the thumbnail only to an owner preview that asked for it, as image/webp, and answers its failure 503', async () => {
    const thumbnail = vi.fn(async (bytes: Uint8Array) => new Uint8Array([bytes.length, 7]))
    expect(await deliverMedia({ decide: async () => eligible('owner-preview', 'image/png', true), store: store(found()).store, thumbnail }))
      .toStrictEqual({ status: 200, headers: { ...PRIVATE, 'Content-Type': 'image/webp' }, body: new Uint8Array([3, 7]) })
    expect(thumbnail).toHaveBeenCalledOnce()
    // A plain owner preview receives the original although a transformer is passed.
    expect(await deliverMedia({ decide: async () => eligible('owner-preview', 'image/png', false), store: store(found()).store, thumbnail }))
      .toStrictEqual({ status: 200, headers: { ...PRIVATE, 'Content-Type': 'image/png' }, body: new Uint8Array([1, 2, 3]) })
    // Visitors receive the original whatever the caller passes, even a forged public decision asking for it.
    expect(await deliverMedia({ decide: async () => eligible('public', 'image/png', true), store: store(found()).store, thumbnail }))
      .toStrictEqual({ status: 200, headers: { ...PRIVATE, 'Content-Type': 'image/png' }, body: new Uint8Array([1, 2, 3]) })
    expect(thumbnail).toHaveBeenCalledOnce()
    // Without a transformer the owner receives the original.
    expect((await deliverMedia({ decide: async () => eligible('owner-preview', 'image/jpeg', true), store: store(found()).store })).headers['Content-Type']).toBe('image/jpeg')
    // A missing file stays a 404, and the transformer is not called.
    const unused = vi.fn(async () => new Uint8Array([1]))
    expect(await deliverMedia({ decide: async () => eligible('owner-preview', 'image/jpeg', true), store: store({ kind: 'missing' }).store, thumbnail: unused })).toStrictEqual(empty(404))
    expect(unused).not.toHaveBeenCalled()
    expect(await deliverMedia({ decide: async () => eligible('owner-preview', 'image/jpeg', true), store: store(found()).store, thumbnail: async () => { throw new Error('sharp') } })).toStrictEqual(empty(503))
    expect(await deliverMedia({ decide: async () => eligible('owner-preview', 'image/jpeg', true), store: store(found()).store, thumbnail: async () => 'x' as unknown as Uint8Array })).toStrictEqual(empty(503))
  })
})
