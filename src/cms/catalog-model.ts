import { activePriceMinor, type PricingState } from '../domain/active-price'
import { isCurrencyCode } from '../domain/currency'
import { isLiveReference } from './store-mode'

export type RawProduct = PricingState & {
  id: number; slug?: string | null; stableId?: string | null; name?: string | null;
  description?: string | null; collection?: number | null; scene?: number | null;
  primaryMedia?: number | null; images?: unknown; priceMinor?: number | null; currency?: string | null;
  sceneOrder?: number | null; _status?: string | null
}
export type RawMedia = { id: number; ownerProduct?: unknown; filename?: string | null; width?: number | null; height?: number | null; altFr?: string | null; altAr?: string | null }

export function relationshipId(value: unknown): number | undefined {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'number') return value.id
  return undefined
}

/**
 * Whether a piece can be shown. `references`: in the demonstration (the default, unchanged), a demonstration reference
 * (`DEMO-CMS-…`); in a live store (src/cms/store-mode.ts), a live reference and never a
 * demonstration one. Every other rule is the same in both.
 */
export function isComplete(fr: RawProduct | undefined, ar: RawProduct | undefined, media: RawMedia | undefined, allowDraft = false, references: 'demonstration' | 'live' = 'demonstration'): boolean {
  return Boolean(fr && ar && media && (allowDraft || (fr._status === 'published' && ar._status === 'published')) &&
    fr.slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fr.slug) && (references === 'live' ? isLiveReference(fr.stableId) : fr.stableId?.startsWith('DEMO-CMS-')) &&
    fr.name?.trim() && ar.name?.trim() && fr.description?.trim() && ar.description?.trim() &&
    relationshipId(fr.collection) && relationshipId(fr.scene) && relationshipId(fr.primaryMedia) &&
    activePriceMinor(fr) !== null && isCurrencyCode(fr.currency) &&
    media.filename && media.width && media.height && media.altFr?.trim() && media.altAr?.trim())
}

export function orderedSceneProductIds(entries: { id: string; order: number }[]): string[] {
  return [...entries].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map((entry) => entry.id)
}
