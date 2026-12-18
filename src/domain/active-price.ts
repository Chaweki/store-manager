/** Version-specific pricing facts. Legacy records without a method are fixed. */
export type PricingState = {
  pricingMethod?: unknown
  priceMinor?: unknown
  customPriceMinor?: unknown
  customPriceReason?: unknown
  /** The amount an activation put in this version, and that activation (an id or a populated document). */
  calculatedPriceMinor?: unknown
  calculatedActivation?: unknown
}

export const PRICING_METHODS = Object.freeze(['fixed', 'custom', 'calculated'] as const)
export type PricingMethod = (typeof PRICING_METHODS)[number]

function namesActivation(value: unknown): boolean {
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
}

const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/**
 * The active price of one version: fixed gives the fixed price; custom gives
 * the custom price when the fixed reference and the reason are valid;
 * calculated gives the activated amount when an activation is named (the
 * database guarantees the amount is that activation's). A calculated price
 * needs no fixed reference.
 */
export function activePriceMinor(state: PricingState): number | null {
  const method = state.pricingMethod ?? 'fixed'
  if (method === 'calculated') return namesActivation(state.calculatedActivation) && isAmount(state.calculatedPriceMinor) ? state.calculatedPriceMinor : null
  if (method !== 'fixed' && method !== 'custom') return null
  const amount = method === 'custom' ? state.customPriceMinor : state.priceMinor
  if (method === 'custom' && (typeof state.priceMinor !== 'number' || !Number.isSafeInteger(state.priceMinor) || state.priceMinor <= 0 || typeof state.customPriceReason !== 'string' || !state.customPriceReason.trim())) return null
  return isAmount(amount) ? amount : null
}
