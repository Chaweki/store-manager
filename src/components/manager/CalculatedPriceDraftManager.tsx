'use client'

import type { ReactNode } from 'react'

import type { CalculatedDraftHistoryEntry } from '@/server/modules/calculated-prices/any-engine'
import { CalculatedPriceDraftEditorV2, type StaleParts } from './calculated/CalculatedPriceDraftEditorV2'
import { postDraftV2 } from './calculated/draft-outcome-v2'
import type { PricingChoices } from './calculated/pricing-basis'
import type { LifecycleModel } from './calculated/PriceLifecycle'

/**
 * The live calculated-price draft screen: the server-read state, the Manager route and the server-rendered readiness
 * section. New drafts are engine v2 drafts; the history shows both engines; the product's steps and a stale approval's
 * notice come from the server's evaluation.
 */
export function CalculatedPriceDraftManager({ product, choices, drafts, writable, readiness, evaluatedAt, lifecycle, stale }: {
  product: { readonly id: number; readonly name: string }
  /** True on V3 only: engine-v2 drafts are saved nowhere else (the editor's `writable`). */
  writable: boolean
  choices: PricingChoices
  /** The product's draft chain, oldest first; null when it cannot be verified (the server's `draftChainOf`). */
  drafts: readonly CalculatedDraftHistoryEntry[] | null
  readiness?: ReactNode
  evaluatedAt: string
  lifecycle?: LifecycleModel
  stale?: StaleParts | null
}) {
  return <CalculatedPriceDraftEditorV2 product={product} choices={choices} drafts={drafts} readiness={readiness} evaluatedAt={evaluatedAt} lifecycle={lifecycle} stale={stale} writable={writable}
    submit={(request) => postDraftV2(product.id, request)} />
}
