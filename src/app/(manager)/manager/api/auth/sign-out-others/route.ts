import type { NextRequest } from 'next/server'

import { signOutOthersResponse } from '@/cms/native-auth'

// Ends every other session of the current session's owner, `{}`.
// Handler, refusals and texts: src/cms/native-auth.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return signOutOthersResponse(request)
}
