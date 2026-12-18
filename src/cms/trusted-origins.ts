/**
 * True when plain HTTP is refused (HTTPS origins and secure cookies only): on a hosting platform (VERCEL), or under a
 * database mode other than local or test (runtimeIdentity refuses those at start-up; this holds even if it did not).
 */
function httpsOnly(env: Record<string, string | undefined>): boolean {
  const mode = env.DJS_DATABASE_MODE
  return Boolean(env.VERCEL) || (mode !== undefined && mode !== 'local' && mode !== 'test')
}

/**
 * Explicit browser origins (DJS_TRUSTED_ORIGINS): one to ten exact origins, HTTPS except for explicit loopback
 * development. There is deliberately no localhost default.
 */
export function trustedOriginPolicy(raw: string | undefined, httpsRequired = httpsOnly(process.env)) {
  if (!raw) throw new Error('DJS_TRUSTED_ORIGINS must list the browser origins allowed to manage this store')
  const origins = raw.split(',').map((entry) => entry.trim())
  if (origins.length === 0 || origins.length > 10 || origins.some((entry) => !entry) || new Set(origins).size !== origins.length) {
    throw new Error('DJS_TRUSTED_ORIGINS must contain one to ten distinct origins')
  }
  const protocols = origins.map((entry) => {
    let url: URL
    try { url = new URL(entry) } catch { throw new Error('DJS_TRUSTED_ORIGINS contains an invalid origin') }
    if (entry.includes('*') || entry !== url.origin || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('DJS_TRUSTED_ORIGINS entries must be exact origins without credentials, paths or wildcards')
    }
    if (url.protocol === 'https:') return 'https:'
    if (url.protocol === 'http:' && !httpsRequired && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')) return 'http:'
    throw new Error('DJS_TRUSTED_ORIGINS requires HTTPS except for explicit local loopback development')
  })
  if (new Set(protocols).size !== 1) throw new Error('DJS_TRUSTED_ORIGINS cannot mix HTTP and HTTPS')
  return { origins, secureCookies: protocols[0] === 'https:' }
}
