import { loadCatalog } from '@/cms/catalog'
import { storeMode } from '@/cms/store-mode'
import { liveFailureReason, liveOrigin, sitemapEntries, sitemapXml } from '@/lib/seo'

// sitemap.xml. Demonstration (the default): 404. Live mode: the public projection's home, pieces and collections in French
// and Arabic with their alternates (src/lib/seo.ts sitemapEntries), so no hidden, draft, incomplete or unpublished piece
// is listed; while the live catalogue fails closed, 503 and no list, the reason logged by its code. Read on every request.
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  if (storeMode() !== 'live') return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } })
  let failure: unknown = null
  try {
    const catalog = await loadCatalog('fr')
    const origin = liveOrigin(catalog)
    if (origin) return new Response(sitemapXml(sitemapEntries(origin, catalog)), { status: 200, headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-store' } })
  } catch (error) {
    failure = error
  }
  console.error('Live sitemap.xml unavailable', liveFailureReason(failure))
  return new Response('Unavailable', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '3600' } })
}
