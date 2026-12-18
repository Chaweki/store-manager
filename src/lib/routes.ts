import type { Locale, SceneId } from '@/domain/types'

export function productHref(locale: Locale, sceneId: SceneId, productId: string): string {
  return `/${locale}/vitrine/${sceneId}/bijou/${productId}`
}

/** The published collections: `/{fr|ar}/collections`, and each at its key (`stable_id`, never renamed). */
export function collectionsHref(locale: Locale): string {
  return `/${locale}/collections`
}

export function collectionHref(locale: Locale, collectionId: string): string {
  return `${collectionsHref(locale)}/${collectionId}`
}
