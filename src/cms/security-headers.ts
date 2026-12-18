// The security headers of every response the request gate sees (src/proxy.ts), in every runtime identity:
//
// - Content-Security-Policy, with a fresh nonce per request. Next.js reads that nonce from the request's own
//   `content-security-policy` header (`script-src`, else `default-src`) and puts it on its framework scripts, its page
//   bundles and its inline flight data while it renders. Every page is rendered per request (`force-dynamic`), so every
//   page gets it. The application renders no inline script of its own (the catalogue's light and dark modes are CSS
//   alone), so no script is allowed by hash: HASHED_INLINE_SCRIPTS is empty, and a script added later must be listed
//   there. JSON-LD blocks (`application/ld+json`) are data, never executed: script-src does not govern them;
// - frame-ancestors 'none' (and X-Frame-Options DENY for older browsers): no page may be framed, by any origin;
// - Referrer-Policy: the storefront sends its origin only to other sites; the Manager and the local application send no
//   referrer outside their own origin;
// - Permissions-Policy: the device features no page uses are switched off;
// - X-Content-Type-Options: nosniff;
// - Strict-Transport-Security: only where the deployment's own origin is HTTPS by configuration: a live storefront
//   (DJS_PUBLIC_ORIGIN is validated as https, src/cms/store-mode.ts) and a Manager whose trusted origins are HTTPS
//   (src/cms/trusted-origins.ts). One year; no includeSubDomains and no preload, which would bind names this deployment
//   does not own.
//
// No Node.js import: the request gate's bundle takes Web Crypto (globalThis.crypto) only.

import type { RuntimeIdentity } from './runtime-boundary'
import type { StoreMode } from './store-mode'

/** Every inline script the application renders itself, allowed by hash: none today. */
export const HASHED_INLINE_SCRIPTS: readonly string[] = Object.freeze([])

/** One year, in seconds. */
export const HSTS_MAX_AGE = 31536000

/** The device features switched off for every page (Chrome's names; browsers without the header ignore it). */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'

/** A fresh nonce: 16 random bytes, in base64 (the alphabet Next.js accepts in `'nonce-…'`). */
export function newNonce(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

async function sha256Source(text: string): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return `'sha256-${btoa(String.fromCharCode(...digest))}'`
}

let hashes: Promise<readonly string[]> | undefined
/** The CSP sources of HASHED_INLINE_SCRIPTS, computed once per process. */
export function inlineScriptHashes(): Promise<readonly string[]> {
  hashes ??= Promise.all(HASHED_INLINE_SCRIPTS.map(sha256Source)).then((sources) => Object.freeze(sources))
  return hashes
}

export type PolicyOptions = {
  /** This request's nonce (newNonce). */
  readonly nonce: string
  /** inlineScriptHashes(). */
  readonly hashes: readonly string[]
  /** `next dev`: React needs eval for its development error stacks; never in a production build. */
  readonly development: boolean
  /** The request arrived over HTTPS: an http: subresource URL would be upgraded rather than blocked. */
  readonly https: boolean
}

/** The Content-Security-Policy value. 'strict-dynamic' lets the nonce's scripts load Next's chunks; 'self' is the fallback of browsers without it. */
export function contentSecurityPolicy(options: PolicyOptions): string {
  const { nonce, hashes: sources, development, https } = options
  if (!/^[A-Za-z0-9+/]{22}==$/.test(nonce)) throw new Error('Invalid CSP nonce')
  if (!sources.every((source) => /^'sha256-[A-Za-z0-9+/]{43}='$/.test(source))) throw new Error('Invalid CSP hash')
  return [
    "default-src 'self'",
    ['script-src', "'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...sources, ...(development ? ["'unsafe-eval'"] : [])].join(' '),
    // React renders style attributes (palette variables, sizes) and Next's development build inserts <style> elements:
    // styles stay inline-capable. No nonce here, on purpose: a nonce would make browsers ignore 'unsafe-inline'.
    "style-src 'self' 'unsafe-inline'",
    // Photos come from this origin's /jewelry-media route; blob: is an upload's local preview; data: CSS images.
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ')
}

export type SecurityContext = {
  readonly identity: RuntimeIdentity
  readonly mode: StoreMode
  /** The request's path (`request.nextUrl.pathname`). */
  readonly path: string
  /** The request arrived over HTTPS (`request.nextUrl.protocol`). */
  readonly https: boolean
  /** The Manager's trusted origins are HTTPS (trustedOriginPolicy(...).secureCookies); false in the storefront. */
  readonly secureOrigins: boolean
  /** NODE_ENV is `development` (`next dev`). */
  readonly development: boolean
}

/** Whether this deployment sends Strict-Transport-Security: its own origin is HTTPS by configuration. */
export function sendsHsts(context: Pick<SecurityContext, 'identity' | 'mode' | 'secureOrigins' | 'development'>): boolean {
  if (context.development) return false
  if (context.identity === 'storefront') return context.mode === 'live'
  return context.identity === 'manager' && context.secureOrigins
}

/** Every security header of one response, by name. Pure. */
export function securityHeaders(context: SecurityContext, nonce: string, hashes: readonly string[]): Readonly<Record<string, string>> {
  return Object.freeze({
    'Content-Security-Policy': contentSecurityPolicy({ nonce, hashes, development: context.development, https: context.https }),
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': context.identity === 'storefront' ? 'strict-origin-when-cross-origin' : 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
    'X-Content-Type-Options': 'nosniff',
    ...(sendsHsts(context) ? { 'Strict-Transport-Security': `max-age=${HSTS_MAX_AGE}` } : {}),
  })
}
