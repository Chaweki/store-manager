import { loadCatalog } from '@/cms/catalog'
import { storeMode } from '@/cms/store-mode'
import { liveFailureReason, liveOrigin, robotsTxt } from '@/lib/seo'

// robots.txt. Demonstration (the default): 404, no robots file (every page says `noindex`). Live mode: the store's rules
// and its sitemap; while the live catalogue fails closed (fictional data, an unreadable database), 503 with
// `Disallow: /` and Retry-After, as sitemap.xml: a crawler stops while the error lasts but caches no rule, and the reason
// is logged by its code. Read on every request: the mode is the deployment's, never the build's.
export const dynamic = 'force-dynamic'

const HEADERS = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }

export async function GET(): Promise<Response> {
  if (storeMode() !== 'live') return new Response('Not Found', { status: 404, headers: { ...HEADERS, 'x-robots-tag': 'noindex' } })
  let failure: unknown = null
  try {
    const origin = liveOrigin(await loadCatalog('fr'))
    if (origin) return new Response(robotsTxt(origin), { status: 200, headers: HEADERS })
  } catch (error) {
    failure = error
  }
  console.error('Live robots.txt unavailable', liveFailureReason(failure))
  return new Response(robotsTxt(null), { status: 503, headers: { ...HEADERS, 'retry-after': '3600' } })
}
