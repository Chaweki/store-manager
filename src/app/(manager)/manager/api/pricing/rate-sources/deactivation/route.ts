import type { NextRequest } from 'next/server'

import { pricingReferenceWriteResponse } from '@/cms/pricing-reference-writes'

// Deactivate a rate source (pricing.deactivateRateProfile → djs_r29_profile_deactivate): `{ profile }`.
// Origin, V3 only (503 « Unavailable » under V2), owner session, the JSON nonce (issue or consume), then one bound hold,
// the authentication freshness rule and one definer call: src/cms/pricing-reference-writes.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return pricingReferenceWriteResponse(request, 'rate-profile-deactivate')
}
