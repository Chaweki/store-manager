import type { NextRequest } from 'next/server'
import { trustedOriginPolicy } from './trusted-origins'

/** Unsafe browser requests require an explicit allowlisted Origin. Host headers grant no trust. */
export function isTrustedOrigin(request: Pick<NextRequest, 'headers'>, trustedOrigins: readonly string[] = trustedOriginPolicy(process.env.DJS_TRUSTED_ORIGINS).origins): boolean {
  const origin = request.headers.get('origin')
  if (!origin || !trustedOrigins.includes(origin)) return false
  try {
    const parsed = new URL(origin)
    return parsed.origin === origin
  } catch {
    return false
  }
}
