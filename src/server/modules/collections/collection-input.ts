// The native re-check of a collection write's arguments.
//
// The Manager routes parse the request body with src/cms/collection-input.ts
// and pass the parsed, trimmed values to the service. A native write receives
// those parsed values and checks them again with the same rules, in the same
// order, before any connection is taken. That file cannot be imported here
// (boundary.test.ts); `collection-input.test.ts` proves both give the same
// answer for every case. Each refusal is a reason code; the owner-facing text
// the route shows for each one is mapped in that test.
//
// Stricter than the parse, because a parsed value never has these forms:
// a value that is not a string or not already trimmed, a `publish` flag that
// is not a boolean, and an id that is not a positive 32-bit integer are
// refused as 'collection-arguments' / 'collection-id-invalid'.

import { nativeReasons, type NativeReason } from '../../security/native-error'
import { MAX_ROW_ID } from '../catalog-writes/shared'

export const COLLECTION_NAME_LIMIT = 120

const IDENTIFIER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const COLLECTION_INPUT_REASONS = nativeReasons(
  'collection-arguments',
  'collection-id-invalid',
  'collection-name-fr-required',
  'collection-name-ar-required',
  'collection-name-too-long',
  'collection-identifier-format',
  'collection-identifier-immutable',
)
const R = COLLECTION_INPUT_REASONS

export type NativeCollectionCreate = { readonly stableId: string; readonly nameFr: string; readonly nameAr: string; readonly publish: boolean }
export type NativeCollectionUpdate = { readonly nameFr: string; readonly nameAr: string; readonly publish: boolean }

function ownValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

const trimmedText = (value: unknown): value is string => typeof value === 'string' && value === value.trim()

/** Copies the fields as own data properties, so an accessor never runs twice and a Proxy cannot answer differently later. */
function fields(input: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  try {
    const copy: Record<string, unknown> = {}
    for (const key of keys) copy[key] = ownValue(input, key)
    return copy
  } catch {
    return null
  }
}

/** `collectionNamesError` of src/cms/collection-input.ts, as reason codes. */
function namesRefusal(nameFr: string, nameAr: string): NativeReason | null {
  if (!nameFr) return R['collection-name-fr-required']
  if (!nameAr) return R['collection-name-ar-required']
  if (nameFr.length > COLLECTION_NAME_LIMIT || nameAr.length > COLLECTION_NAME_LIMIT) return R['collection-name-too-long']
  return null
}

/** The checked create input, or the reason it is refused. */
export function checkCollectionCreate(input: unknown): NativeCollectionCreate | NativeReason {
  const value = fields(input, ['stableId', 'nameFr', 'nameAr', 'publish'])
  if (!value) return R['collection-arguments']
  const { stableId, nameFr, nameAr, publish } = value
  if (!trimmedText(stableId) || !trimmedText(nameFr) || !trimmedText(nameAr) || typeof publish !== 'boolean') return R['collection-arguments']
  const names = namesRefusal(nameFr, nameAr)
  if (names) return names
  if (stableId.length > COLLECTION_NAME_LIMIT || !IDENTIFIER.test(stableId)) return R['collection-identifier-format']
  return Object.freeze({ stableId, nameFr, nameAr, publish })
}

/** The checked update input, or the reason it is refused. */
export function checkCollectionUpdate(input: unknown): NativeCollectionUpdate | NativeReason {
  const value = fields(input, ['stableId', 'nameFr', 'nameAr', 'publish'])
  if (!value) return R['collection-arguments']
  // parseCollectionUpdate refuses any defined stableId, whatever its value.
  if (value.stableId !== undefined) return R['collection-identifier-immutable']
  const { nameFr, nameAr, publish } = value
  if (!trimmedText(nameFr) || !trimmedText(nameAr) || typeof publish !== 'boolean') return R['collection-arguments']
  const names = namesRefusal(nameFr, nameAr)
  if (names) return names
  return Object.freeze({ nameFr, nameAr, publish })
}

/** The routes' id rule (`Number.isSafeInteger(id) && id > 0`), bounded to the `serial` column. */
export function isCollectionId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_ROW_ID
}
