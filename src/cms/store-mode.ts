// The deployment's store mode, a deployment setting (never a Manager toggle): `demonstration`, the default, or `live`.
//
// - DJS_STORE_MODE unset, empty or `demonstration`: every storefront page, disclosure, contact dialog and noindex rule is
//   today's, byte for byte; robots.txt and sitemap.xml answer 404 as before.
// - `live`: refused at start-up while a fixture, fictional data or any demonstration-only condition remains: first the
//   deployment's settings (`liveEnvironmentProblems`), then the database's public rows (`liveDataProblems`, at start-up
//   and again on every public catalogue read). Refused in every identity but the storefront's.
// - Anything else: refused (fail closed).
//
// Turning `live` on is deployment-triggered and needs the owner's word for each deployment. Nothing in this
// repository turns it on.
//
// Pure, and with no import at all: scripts/start.mjs loads this file under Node's own TypeScript loader before Next
// starts (as it loads runtime-boundary.ts), which resolves no extensionless relative path and no `@/` alias.

export type StoreMode = 'demonstration' | 'live'

type Env = Readonly<Record<string, string | undefined>>

/** The deployment's mode. Unset or empty is `demonstration`; an unknown value throws. Reads the environment only. */
export function storeMode(env: Env = process.env): StoreMode {
  const value = env.DJS_STORE_MODE
  if (value === undefined || value === '' || value === 'demonstration') return 'demonstration'
  if (value === 'live') return 'live'
  throw new Error('Invalid DJS_STORE_MODE: demonstration or live')
}

/** Dotted DNS labels and a letter (or punycode) top-level label: never an IP address (the store settings' host rule). */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/
/** Top-level names that only ever reach a local machine or network, never a public site. */
const LOCAL_ONLY = new Set(['localhost', 'local', 'internal', 'invalid'])

/**
 * DJS_PUBLIC_ORIGIN as the live store's canonical origin, or null when it is missing or not exactly a public `https`
 * origin: no credentials, port, path, query or fragment; a DNS host (no IP address, no `localhost`); in its normalized
 * form (`https://boutique.example`, a trailing `/` accepted). Never fetched.
 */
export function publicOrigin(env: Env = process.env): string | null {
  const value = env.DJS_PUBLIC_ORIGIN
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null
  if (!HOST.test(url.hostname) || LOCAL_ONLY.has(url.hostname.slice(url.hostname.lastIndexOf('.') + 1))) return null
  if (value !== url.origin && value !== `${url.origin}/`) return null
  return url.origin
}

/** Why the deployment's settings refuse live mode. Codes only: a refusal never repeats a configured value. */
export type LiveEnvironmentProblem =
  | 'identity' // live is the storefront's mode only (the Manager and the legacy application stay as they are)
  | 'node-env' // a production build only (never `next dev`)
  | 'origin' // no valid DJS_PUBLIC_ORIGIN
  | 'catalog-source' // the fixture catalogue (DJS_CATALOG_SOURCE other than `cms`)
  | 'public-catalog' // the closed-catalogue gate (DJS_PUBLIC_CATALOG_ENABLED not `true`)
  | 'homepage-fixture' // a fixture homepage document (DJS_HOMEPAGE_FIXTURE)
  | 'fixture-gallery' // the fixture gallery experiment (DJS_FIXTURE_GALLERY)
  | 'test-database' // a disposable test database (DJS_DATABASE_MODE=test, DJS_TEST_DATABASE_MARKER)
  | 'dev-routes' // the browser lane's `next dev` setting (DJS_E2E_KEEP_DEV_ROUTES)

/** Every reason the deployment's settings refuse live mode; empty when they allow it. Reads the environment only. */
export function liveEnvironmentProblems(env: Env = process.env): LiveEnvironmentProblem[] {
  const problems: LiveEnvironmentProblem[] = []
  if (env.DJS_RUNTIME_IDENTITY !== 'storefront') problems.push('identity')
  if (env.NODE_ENV !== 'production') problems.push('node-env')
  if (publicOrigin(env) === null) problems.push('origin')
  if (env.DJS_CATALOG_SOURCE && env.DJS_CATALOG_SOURCE !== 'cms') problems.push('catalog-source')
  if (env.DJS_PUBLIC_CATALOG_ENABLED !== 'true') problems.push('public-catalog')
  if (env.DJS_HOMEPAGE_FIXTURE) problems.push('homepage-fixture')
  if (env.DJS_FIXTURE_GALLERY) problems.push('fixture-gallery')
  if (env.DJS_DATABASE_MODE === 'test' || env.DJS_TEST_DATABASE_MARKER) problems.push('test-database')
  if (env.DJS_E2E_KEEP_DEV_ROUTES) problems.push('dev-routes')
  return problems
}

/**
 * The start-up check of the deployment's settings, in every identity: an unknown mode throws; `live` throws unless
 * `liveEnvironmentProblems` is empty. The message names the problems' codes, never a value.
 */
export function assertStoreModeEnvironment(env: Env = process.env): StoreMode {
  const mode = storeMode(env)
  if (mode === 'live') {
    const problems = liveEnvironmentProblems(env)
    if (problems.length) throw new Error(`Live store mode refused: ${problems.join(', ')}`)
  }
  return mode
}

/**
 * The fictional store's names: the frame's (src/data/store.ts, the store settings' default) and its demonstration
 * variants in French and Arabic. Compared after NFC, trimming and lower-casing.
 */
export const FICTIONAL_STORE_NAMES: readonly string[] = Object.freeze(['Maison Ondaine', 'Maison Ondaine · démo', 'ميزون أوندين · عرض تجريبي'])
/**
 * A name as the check compares it: without its accents and Arabic vowel marks (combining marks,
 * \p{Mn}, after canonical decomposition: « Ondaïne », « أُونْدِين »), the Arabic tatweel (U+0640) and invisible format
 * characters (bidi marks, zero-width joiners, \p{Cf}), which would hide a word; trimmed and lower-cased.
 */
function folded(name: string): string {
  return name.normalize('NFD').replace(/[\p{Mn}\p{Cf}\u0640]/gu, '').normalize('NFC').trim().toLowerCase()
}
const FICTIONAL_NAMES = new Set(FICTIONAL_STORE_NAMES.map(folded))
/**
 * Words that mark a folded name as the demonstration's: the qualifier in French and English as a word; the fictional
 * brand anywhere in the name (« MaisonOndaine »); in Arabic the brand (أوندين, whose hamza folding
 * removes, or اوندين) and the storefront's own words for « demonstration », « fictional » and « virtual » (تجريبي, وهمي,
 * افتراضي), inside a word, so that an article or a feminine ending (التجريبي, وهمية) is still one.
 */
const DEMONSTRATION_WORDS = /(?<![\p{L}\p{N}])(?:demo|demonstration|fictif|fictive|fictional)(?![\p{L}\p{N}])|ondaine|اوندين|تجريبي|وهمي|افتراضي/u

/**
 * The demonstration reference rule (`DEMO-…`): a reference that starts with DEMO- (every reference the database writes
 * today), also after a two-letter prefix (`XX-DEMO-…`), so a prefixed demonstration reference is still one.
 */
export function isDemonstrationReference(value: unknown): boolean {
  return typeof value === 'string' && /^\s*(?:[A-Z]{2}-)?DEMO-/i.test(value)
}

/**
 * A reference live mode may show: 1 to 64 letters, digits, `.`, `_` or `-`, starting and ending with a letter or digit,
 * and never a demonstration reference. The database assigns none today (every definer writes `DEMO-CMS-<uuid>`): the
 * scheme for a real store's references is a later, deployment-triggered decision.
 */
export function isLiveReference(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/.test(value) && !isDemonstrationReference(value)
}

export type LiveStoreFacts = {
  /** The saved store names (store settings). */
  readonly nameFr: unknown
  readonly nameAr: unknown
  /** Every published product's reference and slug, shown or not. */
  readonly products: readonly { readonly reference: unknown; readonly slug: unknown }[]
}

/** Why the database's public rows refuse live mode. Codes only. */
export type LiveDataProblem =
  | 'store-name' // the store's saved name is the fictional store's, or carries a demonstration word
  | 'demo-reference' // a published product with a demonstration reference (DEMO-…)
  | 'demo-slug' // a published product whose slug is a demonstration slug (demo-…, also after a two-letter prefix)

function fictionalName(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const name = folded(value)
  return FICTIONAL_NAMES.has(name) || DEMONSTRATION_WORDS.test(name)
}

/**
 * Whether a request path is under the optional demonstration photos folder (public/demo-media, not shipped), as Next matches public files:
 * after decoding (`/%64emo-media/…` and `/demo-media%2F…` are the same file), in any case, with
 * repeated slashes. A path that does not decode is treated as one. Live mode refuses these paths (src/proxy.ts).
 */
export function isDemonstrationMediaPath(pathname: string): boolean {
  let path: string
  try {
    path = decodeURIComponent(pathname)
  } catch {
    return true
  }
  return /^[/\\]+demo-media(?:[/\\]|$)/i.test(path)
}

/** Every reason the public rows refuse live mode; empty when none. Pure. */
export function liveDataProblems(facts: LiveStoreFacts): LiveDataProblem[] {
  const problems: LiveDataProblem[] = []
  if (fictionalName(facts.nameFr) || fictionalName(facts.nameAr)) problems.push('store-name')
  if (facts.products.some((product) => isDemonstrationReference(product.reference))) problems.push('demo-reference')
  if (facts.products.some((product) => typeof product.slug === 'string' && /^(?:[a-z]{2}-)?demo-/i.test(product.slug))) problems.push('demo-slug')
  return problems
}

/** Throws a fixed error naming the problems' codes unless the public rows allow live mode. */
export function assertLiveData(facts: LiveStoreFacts): void {
  const problems = liveDataProblems(facts)
  if (problems.length) throw new Error(`Live store mode refused: ${problems.join(', ')}`)
}
