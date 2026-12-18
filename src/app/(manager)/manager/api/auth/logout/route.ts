import type { NextRequest } from 'next/server'

import { signOutResponse } from '@/cms/native-auth'

// Native owner sign-out: revokes this cookie's session, then clears the cookie.
// Handler, refusals and texts: src/cms/native-auth.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return signOutResponse(request)
}
