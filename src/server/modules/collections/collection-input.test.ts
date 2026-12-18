// The native re-check gives the Manager parse's answer for every case.
//
// src/cms/collection-input.ts is imported by this test only (boundary.test.ts
// checks runtime files): it is the route's parse, whose texts the Manager shows.
import { describe, expect, it } from 'vitest'

import { parseCollectionCreate, parseCollectionUpdate } from '../../../cms/collection-input'
import { COLLECTION_INPUT_REASONS as R, checkCollectionCreate, checkCollectionUpdate, isCollectionId } from './collection-input'

/** The parse's owner-facing text for each reason. */
const TEXT: Record<string, string> = {
  [R['collection-name-fr-required']]: 'French collection name is required',
  [R['collection-name-ar-required']]: 'Arabic collection name is required',
  [R['collection-name-too-long']]: 'Collection names are limited to 120 characters',
  [R['collection-identifier-format']]: 'Use a lowercase identifier with hyphens (120 characters maximum)',
  [R['collection-identifier-immutable']]: 'Identifier cannot change',
}

const long = 'n'.repeat(121)
const createBodies: Record<string, unknown>[] = [
  { stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: false },
  { stableId: 'bagues', nameFr: '  Bagues  ', nameAr: ' خواتم ', publish: 'yes' },
  { stableId: 'bagues', nameFr: '', nameAr: 'خواتم', publish: true },
  { stableId: 'bagues', nameFr: '   ', nameAr: '', publish: true },
  { stableId: 'bagues', nameFr: 'Bagues', nameAr: '', publish: true },
  { stableId: 'bagues', nameFr: long, nameAr: 'خواتم', publish: true },
  { stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خ'.repeat(121), publish: true },
  { stableId: 'bagues', nameFr: 'n'.repeat(120), nameAr: 'خ'.repeat(120), publish: true },
  { stableId: 'Bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: 'bagues--or', nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: '-bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: 'a'.repeat(121), nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: 'a'.repeat(120), nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: '', nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { stableId: 'bagues-or-2026', nameFr: 'Bagues', nameAr: 'خواتم' },
  { stableId: 'bagues', nameFr: long, nameAr: '', publish: true },
]
const updateBodies: Record<string, unknown>[] = [
  { nameFr: 'Bagues', nameAr: 'خواتم', publish: true },
  { nameFr: 'Bagues', nameAr: 'خواتم', publish: 1 },
  { nameFr: ' Bagues', nameAr: 'خواتم ' },
  { nameFr: '', nameAr: 'خواتم', publish: false },
  { nameFr: 'Bagues', nameAr: '', publish: false },
  { nameFr: long, nameAr: 'خواتم', publish: false },
  { stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: false },
  { stableId: null, nameFr: 'Bagues', nameAr: 'خواتم', publish: false },
  { stableId: undefined, nameFr: 'Bagues', nameAr: 'خواتم', publish: false },
]

/** What the route passes on after a successful parse, or the trimmed fields after a refused one. */
const trimmed = (body: Record<string, unknown>) => Object.fromEntries(Object.entries(body).map(([key, value]) => [key, key === 'publish' ? value === true : typeof value === 'string' ? value.trim() : value]))

describe('collection input re-check', () => {
  it('accepts exactly what parseCollectionCreate accepts, and refuses with the reason of its text', () => {
    for (const body of createBodies) {
      const parsed = parseCollectionCreate(body)
      const native = checkCollectionCreate(typeof parsed === 'string' ? trimmed(body) : parsed)
      if (typeof parsed === 'string') expect(TEXT[native as string], JSON.stringify(body)).toBe(parsed)
      else expect(native, JSON.stringify(body)).toEqual(parsed)
    }
  })

  it('accepts exactly what parseCollectionUpdate accepts, and refuses with the reason of its text', () => {
    for (const body of updateBodies) {
      const parsed = parseCollectionUpdate(body)
      const native = checkCollectionUpdate(typeof parsed === 'string' ? trimmed(body) : parsed)
      if (typeof parsed === 'string') expect(TEXT[native as string], JSON.stringify(body)).toBe(parsed)
      else expect(native, JSON.stringify(body)).toEqual(parsed)
    }
  })

  it('refuses forms a parsed value never has', () => {
    const valid = { stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: false }
    for (const input of [null, undefined, 'bagues', 42, [valid], { ...valid, nameFr: ' Bagues' }, { ...valid, stableId: 7 }, { ...valid, publish: 'false' }, { ...valid, publish: undefined }]) {
      expect(checkCollectionCreate(input)).toBe(R['collection-arguments'])
    }
    expect(checkCollectionUpdate({ nameFr: 'Bagues', nameAr: 'خواتم' })).toBe(R['collection-arguments'])
    expect(checkCollectionUpdate({ nameFr: 'Bagues', nameAr: ['خواتم'], publish: true })).toBe(R['collection-arguments'])
  })

  it('reads each field once, as an own data property, and returns a frozen copy', () => {
    let reads = 0
    const tricky = Object.create({ nameAr: 'inherited' }, {
      stableId: { value: 'bagues', enumerable: true },
      nameFr: { get: () => { reads += 1; return 'Bagues' }, enumerable: true },
      publish: { value: true, enumerable: true },
    })
    expect(checkCollectionCreate(tricky)).toBe(R['collection-arguments'])
    expect(reads).toBe(0)
    const throwing = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error('secret value 4242') } })
    expect(checkCollectionCreate(throwing)).toBe(R['collection-arguments'])
    const checked = checkCollectionCreate({ stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: true, extra: 'ignored' })
    expect(checked).toEqual({ stableId: 'bagues', nameFr: 'Bagues', nameAr: 'خواتم', publish: true })
    expect(Object.isFrozen(checked)).toBe(true)
  })

  it('accepts the ids the routes accept, within the serial column', () => {
    for (const id of [1, 42, 2_147_483_647]) expect(isCollectionId(id)).toBe(true)
    for (const id of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, '1', null, undefined]) expect(isCollectionId(id)).toBe(false)
  })
})
