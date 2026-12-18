// Where the Manager's « View storefront » links point. The Manager and the catalogue are separate processes on separate
// loopback ports (scripts/dev-v3.ts: 3430 and 3431); in the Manager's own identity the public catalogue is always
// closed (src/cms/catalog.ts). The launcher names the catalogue's origin in DJS_CATALOGUE_ORIGIN; only a plain-HTTP
// loopback origin is used, so the link can never send the owner to another host. Anything else keeps the link relative.
import { LOOPBACK_HTTP_ORIGIN } from './runtime-boundary'

type Environment = Record<string, string | undefined>

/** A catalogue path ("/fr", "/fr/vitrine/…") as the Manager links to it. */
export function catalogueHref(path: string, env: Environment = process.env): string {
  const origin = env.DJS_CATALOGUE_ORIGIN
  if (!origin || !LOOPBACK_HTTP_ORIGIN.test(origin) || Number(origin.slice(origin.lastIndexOf(':') + 1)) > 65535) return path
  return `${origin}${path}`
}
