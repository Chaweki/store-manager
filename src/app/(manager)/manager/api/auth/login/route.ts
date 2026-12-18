import type { NextRequest } from 'next/server'

import { signInResponse } from '@/cms/native-auth'

// Native owner sign-in: `{ email, password }`, sets the session cookie.
// Handler, refusals and texts: src/cms/native-auth.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return signInResponse(request)
}
