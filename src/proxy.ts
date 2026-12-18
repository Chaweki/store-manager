import { NextResponse, type NextRequest } from 'next/server'

import { isTrustedOrigin } from './cms/origin'
import { trustedOriginPolicy } from './cms/trusted-origins'
import { runtimeIdentity, runtimeRouteRefusal } from './cms/runtime-boundary'
import { inlineScriptHashes, newNonce, securityHeaders } from './cms/security-headers'
import { isDemonstrationMediaPath, storeMode } from './cms/store-mode'

const policy = runtimeIdentity() === 'storefront' ? null : trustedOriginPolicy(process.env.DJS_TRUSTED_ORIGINS)
const origins = policy?.origins ?? []

// This gate requires a trusted Origin on every unsafe /manager/api request,
// native sign-in, sign-out and re-authentication included, before
// route handling; the routes check it again. A refusal is answered here; null lets the request through.
async function gate(request: NextRequest): Promise<Response | null> {
  const refusal = runtimeRouteRefusal(runtimeIdentity(), request.method, request.nextUrl.pathname)
  if (refusal) return new Response('Unavailable', { status: refusal })
  // A live store never serves the fixture's demonstration photos (public/demo-media, an optional local folder this repository does not ship), under any
  // spelling of their path (the pathname keeps its percent-encoding; Next decodes it).
  if (storeMode() === 'live' && isDemonstrationMediaPath(request.nextUrl.pathname)) return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } })
  if (!['/api', '/admin', '/manager/api'].some((prefix) => request.nextUrl.pathname === prefix || request.nextUrl.pathname.startsWith(`${prefix}/`))) return null
  if (request.method === 'GET' || request.method === 'HEAD') return null
  if (!isTrustedOrigin(request, origins)) {
    return Response.json({ error: 'Invalid origin' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }
  return null
}

// Every answer carries the security headers (src/cms/security-headers.ts). A request let through also
// carries this request's Content-Security-Policy itself, which is where Next.js reads the nonce it puts on its scripts
// while it renders; any policy the client sent is replaced.
export async function proxy(request: NextRequest) {
  const refusal = await gate(request)
  const nonce = newNonce()
  const headers = securityHeaders({
    identity: runtimeIdentity(),
    mode: storeMode(),
    path: request.nextUrl.pathname,
    https: request.nextUrl.protocol === 'https:',
    secureOrigins: policy?.secureCookies ?? false,
    development: process.env.NODE_ENV === 'development',
  }, nonce, await inlineScriptHashes())
  let response: Response
  if (refusal) {
    response = refusal
  } else {
    const forwarded = new Headers(request.headers)
    forwarded.delete('content-security-policy-report-only')
    forwarded.set('content-security-policy', headers['Content-Security-Policy'])
    response = NextResponse.next({ request: { headers: forwarded } })
  }
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
  return response
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
