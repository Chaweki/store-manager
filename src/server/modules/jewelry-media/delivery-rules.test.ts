// The request and stored-row rules against the route's own expressions.
import { describe, expect, it } from 'vitest'

import { isPlainMediaFilename } from '@/cms/media-usage-model'

import { ABSENT, MEDIA_CONTENT_TYPES, deliverableMedia, isMediaContentType, isSafeMediaFilename, parseMediaRequest } from './delivery-rules'

// src/app/jewelry-media/[id]/route.ts as it was before the switch to native delivery, verbatim: the id rule, the mode, the stored-row checks.
function routeId(rawId: string): number | null {
  const id = Number(rawId)
  return !Number.isSafeInteger(id) || id <= 0 ? null : id
}
const routeFilenameOk = (filename: string | null | undefined, prefix: unknown, objectKey: unknown) =>
  !(!filename || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(filename) || filename.includes('..') || prefix || objectKey)
const routeTypeOk = (mimeType: string | null | undefined) => ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType ?? '')

const RAW_IDS = [
  '1', '7', '007', ' 7', '7 ', '\n7', '\t7\t', '7\u00a0', '\u20287', '+7', '7.0', '7.', '.7', '0x7', '0X1f', '0b111', '0o7', '7e0', '1e3', '1E3',
  '', ' ', '0', '-0', '-1', '1.5', 'abc', '7a', 'Infinity', '-Infinity', 'NaN', '٧', '７', '9007199254740991', '9007199254740992', '9007199254740993',
  '2147483647', '2147483648', '1e21', '0x', '1_000', '1,0', 'null', 'undefined', '[]', '%37',
]

describe('media request parsing', () => {
  it('accepts exactly the ids the route accepts, with the same value', () => {
    for (const raw of RAW_IDS) {
      const request = parseMediaRequest(raw, { preview: null, size: null })
      const expected = routeId(raw)
      expect(request, JSON.stringify(raw)).toStrictEqual(expected === null ? { kind: 'invalid' } : { kind: 'public', id: expected })
    }
    // Spellings the route accepts for photo 7, preserved.
    for (const raw of ['007', ' 7', '+7', '7.0', '0x7', '7e0', '0b111', '0o7']) expect(parseMediaRequest(raw, { preview: null, size: null })).toStrictEqual({ kind: 'public', id: 7 })
  })

  it('is the owner preview only for preview exactly "1", and the thumbnail only for size exactly "thumb"', () => {
    expect(parseMediaRequest('7', { preview: '1', size: null })).toStrictEqual({ kind: 'owner-preview', id: 7, thumbnail: false })
    expect(parseMediaRequest('7', { preview: '1', size: 'thumb' })).toStrictEqual({ kind: 'owner-preview', id: 7, thumbnail: true })
    for (const preview of ['true', '01', '1 ', ' 1', 'yes', '', '0']) expect(parseMediaRequest('7', { preview, size: 'thumb' })).toStrictEqual({ kind: 'public', id: 7 })
    for (const size of ['Thumb', 'thumb ', 'small', '']) expect(parseMediaRequest('7', { preview: '1', size })).toStrictEqual({ kind: 'owner-preview', id: 7, thumbnail: false })
    // An invalid id is invalid whatever the query says.
    expect(parseMediaRequest('0', { preview: '1', size: 'thumb' })).toStrictEqual({ kind: 'invalid' })
    // Only a decoded path segment (a string) is an id.
    for (const raw of [7, null, undefined, ['7'], { toString: () => '7' }]) expect(parseMediaRequest(raw, { preview: null, size: null })).toStrictEqual({ kind: 'invalid' })
  })

  it('returns frozen requests', () => {
    expect(Object.isFrozen(parseMediaRequest('7', { preview: null, size: null }))).toBe(true)
    expect(Object.isFrozen(parseMediaRequest('x', { preview: null, size: null }))).toBe(true)
    expect(Object.isFrozen(parseMediaRequest('7', { preview: '1', size: null }))).toBe(true)
  })
})

const NAMES = [
  'a.jpg', 'A-1_b.webp', 'photo.2026.png', '0', 'x..', 'x.', '', '.hidden', '-x.jpg', '_x.jpg', '../x', '..', 'a..b', 'a/b', 'a\\b', 'C:x', 'C:\\x', '/etc/passwd',
  'a\0b', 'a b', 'é.jpg', 'x\n', '\nx', 'nul.jpg', 'CON', 'x:stream', 'x~1.jpg', 'x%2F', 'x?.jpg', 'x*.jpg',
]

describe('stored-row rules', () => {
  it('accepts exactly the file names the route and the library rule accept', () => {
    for (const name of NAMES) {
      expect(isSafeMediaFilename(name), JSON.stringify(name)).toBe(routeFilenameOk(name, '', null))
      expect(isSafeMediaFilename(name), JSON.stringify(name)).toBe(isPlainMediaFilename(name))
    }
    for (const value of [null, undefined, 7, ['a.jpg'], { toString: () => 'a.jpg' }]) expect(isSafeMediaFilename(value)).toBe(false)
  })

  it('whitelists exactly the route\'s three content types', () => {
    expect([...MEDIA_CONTENT_TYPES]).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/JPEG', 'image/jpg', 'image/gif', 'image/svg+xml', 'text/html', 'image/webp ', '', null, undefined]) {
      expect(isMediaContentType(type), String(type)).toBe(routeTypeOk(type))
    }
  })

  it('applies the route\'s checks in its order, and answers every refusal as absent', () => {
    const cases: { filename: string | null; mimeType: string | null; prefix: string | null; objectKey: string | null }[] = []
    for (const filename of ['a.jpg', '', null, '../a.jpg', 'a/b.jpg', 'a..jpg']) {
      for (const mimeType of ['image/jpeg', 'image/webp', 'image/gif', null]) {
        for (const prefix of [null, '', 'p', ' ']) {
          for (const objectKey of [null, '', 'k']) cases.push({ filename, mimeType, prefix, objectKey })
        }
      }
    }
    for (const fields of cases) {
      const served = routeFilenameOk(fields.filename, fields.prefix, fields.objectKey) && routeTypeOk(fields.mimeType)
      for (const mode of ['owner-preview', 'public'] as const) {
        const decision = deliverableMedia(fields, mode)
        expect(decision, JSON.stringify(fields)).toStrictEqual(served ? { kind: 'eligible', mode, filename: fields.filename, contentType: fields.mimeType, thumbnail: false } : ABSENT)
        expect(Object.isFrozen(decision)).toBe(true)
      }
    }
    expect(cases.length).toBe(288)
  })

  it('keeps a requested thumbnail for the owner preview only', () => {
    const fields = { filename: 'a.jpg', mimeType: 'image/png', prefix: null, objectKey: null }
    expect(deliverableMedia(fields, 'owner-preview', true)).toMatchObject({ kind: 'eligible', thumbnail: true })
    expect(deliverableMedia(fields, 'public', true)).toMatchObject({ kind: 'eligible', thumbnail: false })
    for (const value of [false, undefined, 'true', 1]) expect(deliverableMedia(fields, 'owner-preview', value as boolean)).toMatchObject({ thumbnail: false })
    expect(deliverableMedia({ ...fields, prefix: 'p' }, 'owner-preview', true)).toStrictEqual(ABSENT)
  })
})
