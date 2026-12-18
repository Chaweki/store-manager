// What the calculated-price draft submitter reports to the screen.
import type { CalculatedDraftRecord } from '@/domain/calculated-price-draft'
import type { GoldQuoteRecord } from '@/domain/gold-quote'

/**
 * What the caller's submitter reports. Only an answer that states the outcome
 * and carries the product's draft history and the quotes is believed; an
 * unknown outcome is "failed", and the screen never claims a save it cannot
 * confirm.
 */
export type CalculatedDraftSubmitOutcome =
  | { readonly status: 'saved' | 'conflict' | 'quote_changed' | 'unchanged' | 'preview_mismatch'; readonly drafts: readonly CalculatedDraftRecord[]; readonly quotes: readonly GoldQuoteRecord[] }
  | { readonly status: 'currency_unavailable' }
  | { readonly status: 'invalid' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed' }
