import type { NextRequest } from 'next/server'

import { changePasswordResponse } from '@/cms/native-auth'

// The owner's password change from the current session,
// `{ currentPassword, newPassword }`; every other session ends. Handler, refusals and texts: src/cms/native-auth.ts.
export async function POST(request: NextRequest): Promise<Response> {
  return changePasswordResponse(request)
}
