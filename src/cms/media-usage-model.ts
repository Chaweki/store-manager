// What a photo is used for, and what may be done with it. Pure, so the same
// answers reach the server's rules, the Photothèque and the picker. No import: the client
// bundles this file.

/** An upload this recent may still sit in an open form, waiting for its product's save. */
export const deletionHoldMs = 24 * 60 * 60 * 1000

export type PhotoReference = {
  product: number
  /** The product's main row, its latest version, or an older retained version. */
  place: 'main' | 'latest' | 'older'
  primary: boolean
  /** The main row's status: a draft product has a main row too. */
  productPublished: boolean
  altFr: string | null
  altAr: string | null
}

export type PhotoFacts = {
  references: PhotoReference[]
  owner: number | null
  createdAt: string | Date
  /** The public catalogue serves it: the same read the delivery route trusts. */
  isPublic: boolean
  /** A permanent deletion has started and has not finished. */
  deleting: boolean
}

export type PhotoState = 'public' | 'published' | 'draft' | 'history' | 'removed' | 'recent' | 'unattached' | 'deleting'

export function photoState({ references, owner, createdAt, isPublic, deleting }: PhotoFacts, now: Date): PhotoState {
  if (deleting) return 'deleting'
  if (isPublic) return 'public'
  if (references.some((reference) => reference.place === 'main' && reference.productPublished)) return 'published'
  if (references.some((reference) => reference.place !== 'older')) return 'draft'
  if (references.length > 0) return 'history'
  if (owner !== null) return 'removed'
  return now.getTime() - new Date(createdAt).getTime() < deletionHoldMs ? 'recent' : 'unattached'
}

export const attachedRefusal = 'This photo is attached to a product'
export const usedRefusal = 'This photo is used by a product'
export const recentRefusal = 'This photo was uploaded less than 24 hours ago'

/**
 * Why a photo may not be deleted, or null. `discard` is the editor taking back its own
 * upload, which an open form has just finished with, so the hold does not apply to it.
 */
export function deletionRefusal(facts: Pick<PhotoFacts, 'references' | 'owner' | 'createdAt'>, now: Date, { discard = false }: { discard?: boolean } = {}): string | null {
  if (discard) return facts.owner !== null || facts.references.length > 0 ? attachedRefusal : null
  if (facts.references.length > 0) return usedRefusal
  if (facts.owner === null && now.getTime() - new Date(facts.createdAt).getTime() < deletionHoldMs) return recentRefusal
  return null
}

/** The rule the save enforces, for the picker. `product` is null on a product not saved yet. */
export function pickableBy({ references, owner, deleting }: Pick<PhotoFacts, 'references' | 'owner' | 'deleting'>, product: number | null): boolean {
  if (deleting) return false
  if (owner !== null) return owner === product
  return references.every((reference) => reference.product === product)
}

/** A stored name the delivery route would serve: no folder, no traversal. */
export const isPlainMediaFilename = (name: unknown): name is string => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) && !name.includes('..')
