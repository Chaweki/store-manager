// The server's rules for a collection. Pure, so the client form can show
// the same answers before sending. No import: the client bundles this file.

export const collectionNameLimit = 120
export const moveLimit = 100

const identifierPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export type CollectionNames = { nameFr: string; nameAr: string }
export type CollectionCreate = CollectionNames & { stableId: string; publish: boolean }
export type CollectionUpdate = CollectionNames & { publish: boolean }

const record = (body: unknown): Record<string, unknown> | null => body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function collectionNamesError({ nameFr, nameAr }: CollectionNames): string | null {
  if (!nameFr) return 'French collection name is required'
  if (!nameAr) return 'Arabic collection name is required'
  if (nameFr.length > collectionNameLimit || nameAr.length > collectionNameLimit) return 'Collection names are limited to 120 characters'
  return null
}

export function collectionIdentifierError(stableId: string): string | null {
  return stableId.length <= collectionNameLimit && identifierPattern.test(stableId) ? null : 'Use a lowercase identifier with hyphens (120 characters maximum)'
}

export function parseCollectionCreate(body: unknown): CollectionCreate | string {
  const fields = record(body)
  if (!fields) return 'Send the collection as JSON'
  const input = { nameFr: text(fields.nameFr), nameAr: text(fields.nameAr), stableId: text(fields.stableId), publish: fields.publish === true }
  return collectionNamesError(input) ?? collectionIdentifierError(input.stableId) ?? input
}

export function parseCollectionUpdate(body: unknown): CollectionUpdate | string {
  const fields = record(body)
  if (!fields) return 'Send the collection as JSON'
  if (fields.stableId !== undefined) return 'Identifier cannot change'
  const input = { nameFr: text(fields.nameFr), nameAr: text(fields.nameAr), publish: fields.publish === true }
  return collectionNamesError(input) ?? input
}

export function parseMoveProducts(body: unknown): number[] | string {
  const ids = record(body)?.productIds
  if (!Array.isArray(ids) || ids.length === 0) return 'Choose at least one product'
  if (ids.length > moveLimit) return 'Choose at most 100 products at once'
  if (!ids.every((id) => Number.isSafeInteger(id) && Number(id) > 0)) return 'A selected product no longer exists'
  return [...new Set(ids as number[])]
}
