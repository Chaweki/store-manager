// The Set-Cookie value of a session: a pure builder, no route.
//
// Payload 3.90.2 (`payload/dist/auth/cookies.js`, `generatePayloadCookie`) sets
// `payload-token=<jwt>; Expires=<8 h>; Path=/; Secure=true; HttpOnly=true;
// SameSite=Lax`, with `Secure` only when Users.ts asks for it (the trusted
// origins are HTTPS, `trustedOriginPolicy`), and no Domain. This builder keeps
// the name, Path, HttpOnly, SameSite=Lax, Secure-when-hosted and the absence of
// Domain, and differs in two harmless ways: the flags are written bare
// (`Secure`, `HttpOnly`, as RFC 6265 defines them; browsers ignore Payload's
// `=true`), and Max-Age is added next to Expires, so the cookie ends with the
// session whatever the browser's clock says.
//
// Whether the request is hosted is the caller's decision (`secure`): this
// module reads no environment.

import { AUTH_REASONS } from './policy'
import { NativeOperationError } from '../security/native-error'

export const SESSION_COOKIE_OPERATION = 'auth.cookie'

/** `${cookiePrefix}-token` with Payload's default prefix (TV-1 asserts the prefix). */
export const SESSION_COOKIE_NAME = 'payload-token'

/** A JWT's alphabet: nothing that could end the cookie value or start an attribute. */
const TOKEN_VALUE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MAX_TOKEN_LENGTH = 4096

function refuse(): never {
  throw new NativeOperationError(SESSION_COOKIE_OPERATION, 'invalid', null, AUTH_REASONS['cookie-arguments'])
}

export type SessionCookieOptions = {
  /** The session token: `revealSessionToken(grant)`. */
  readonly token: string
  /** When the session ends (`AuthenticatedSession.expiresAt`). */
  readonly expiresAt: Date
  /** The injected clock, in milliseconds, for Max-Age. */
  readonly now: number
  /** True when hosted (HTTPS): the caller passes `trustedOriginPolicy(...).secureCookies`. */
  readonly secure: boolean
}

/** `payload-token=<token>; Path=/; Expires=…; Max-Age=…; HttpOnly[; Secure]; SameSite=Lax`. */
export function sessionCookie(options: SessionCookieOptions): string {
  const { token, expiresAt, now, secure } = options
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !TOKEN_VALUE.test(token)) refuse()
  if (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) || typeof now !== 'number' || !Number.isFinite(now) || typeof secure !== 'boolean') refuse()
  const maxAge = Math.floor((expiresAt.getTime() - now) / 1000)
  if (maxAge <= 0) refuse()
  return [`${SESSION_COOKIE_NAME}=${token}`, 'Path=/', `Expires=${expiresAt.toUTCString()}`, `Max-Age=${maxAge}`, 'HttpOnly', ...(secure ? ['Secure'] : []), 'SameSite=Lax'].join('; ')
}

/** The cookie that removes the session cookie at sign-out: empty value, expired, same attributes. */
export function clearedSessionCookie(options: { readonly secure: boolean }): string {
  if (typeof options?.secure !== 'boolean') refuse()
  return [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'Max-Age=0', 'HttpOnly', ...(options.secure ? ['Secure'] : []), 'SameSite=Lax'].join('; ')
}
