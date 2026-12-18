import type { NextRequest } from 'next/server'

import { pricingReferenceWriteResponse } from '@/cms/pricing-reference-writes'

// Set the store rounding rules (pricing.setStoreRules → djs_r29_store_rules_set): `{ increments, expectedActive, expectedRevision }`.
// Origin, V3 only (503 « Unavailable » under V2), owner session, the JSON nonce (issue or consume), then one bound hold,
// the authentication freshness rule and one definer call: src/cms/pricing-reference-writes.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return pricingReferenceWriteResponse(request, 'store-rules-set')
}
