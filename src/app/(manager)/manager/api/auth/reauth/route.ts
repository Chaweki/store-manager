import type { NextRequest } from 'next/server'

import { reauthenticateResponse } from '@/cms/native-auth'

// Fresh re-authentication for calculated-price approvals and activations: `{ password }`, rotates the session.
// Handler, refusals and texts: src/cms/native-auth.ts.
// The same authentication freshness rule (signed in at most 5 minutes before, on the database's clock) also
// covers the four reference-data writes under /manager/api/pricing/ (rate sources, their deactivation, rates, store
// rules: src/cms/pricing-reference-writes.ts); a stale session there answers 403 `reauthentication_required`.
export async function POST(request: NextRequest): Promise<Response> {
  return reauthenticateResponse(request)
}
