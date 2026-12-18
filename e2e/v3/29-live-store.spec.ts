import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

import { annotateTopology, completeDraft, createDraft, Db, FRENCH, lane, publish, hide, signIn, type DraftTexts } from '../native/support'
import { fixtureConnection } from './fixture'
import { LOGIN_PHOTO } from '../../src/app/(manager)/manager/login/login-photo'

// Live-store readiness of the public catalogue. Two blocks, one per store mode of the integrated lane
// (scripts/run-v3-e2e.ts --lane-storefront [--lane-store-mode=live]):
//
// - live: the storefront's `npm start` in live mode (the lane's start-up probes already refused every demonstration
//   condition). robots.txt, sitemap.xml, English refused, the demonstration photos refused; each page's head as a crawler
//   reads it (no JavaScript): canonical URL, hreflang, Open Graph, Twitter card; no demonstration word or notice. A piece
//   published through the Manager carries a demonstration reference (every definer writes DEMO-CMS-…): the whole live
//   store fails closed until the run's superuser gives it a live reference (a fixture step outside the application:
//   there is no live reference scheme yet). Then it is listed, while a hidden and an unpublished piece are not. French
//   and Arabic at 320/390/768/1024/1440 px, axe at 390 and 1440 (automated checks only, which do not establish
//   conformance), the keyboard to the piece's collection. Screenshots go to test-results/ (never committed).
// - demonstration: robots.txt and sitemap.xml 404, noindex, no canonical, the demonstration notice.
//
// The catalogue has no contact links, no dialogs, no structured data (JSON-LD), no list pages and no English pages: the
// former storefront's checks of those are not carried over; the absence of structured data is asserted.

const MODE = process.env.DJS_NATIVE_E2E_STORE_MODE === 'live' ? 'live' : 'demonstration'
const ORIGIN = process.env.DJS_NATIVE_E2E_PUBLIC_ORIGIN ?? ''
type LiveStore = { nameFr: string; nameAr: string }
const STORE: LiveStore | null = MODE === 'live' ? JSON.parse(process.env.DJS_NATIVE_E2E_LIVE_STORE ?? 'null') as LiveStore : null
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const WIDTHS = [320, 390, 768, 1024, 1440] as const
/** Every demonstration wording of the storefront (src/i18n/messages.ts, src/lib/store-branding.ts), in French, English and Arabic. */
const DEMONSTRATION = /d[ée]monstration|\bd[ée]mo\b|fictif|fictive|fictional|photos IA|vitrine digitale|Maison Ondaine|عرض تجريبي|افتراضي|الذكاء الاصطناعي/i
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
const LIVE_LANE = 'needs the live lane: npm run test:e2e -- --lane-storefront --lane-store-mode=live'

const shop = (route: string) => `${lane.storefrontOrigin}${route}`
const live = (route: string) => `${ORIGIN}${route}`
const product = (locale: string, slug: string) => `/${locale}/vitrine/new-arrivals/bijou/${slug}`

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** A crawler's view: its user agent and no JavaScript, so the page's head is the server's HTML as sent. */
async function crawler(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ userAgent: GOOGLEBOT, javaScriptEnabled: false })
}

type Head = { status: number; title: string; robots: string | null; description: string | null; canonical: string | null; alternates: Record<string, string>; meta: Record<string, string[]>; jsonLd: unknown[]; text: string }

/** The page's head and visible text as the server sent them. */
async function read(context: BrowserContext, url: string): Promise<Head> {
  const page = await context.newPage()
  try {
    const response = await page.goto(url)
    const found = await page.evaluate(() => {
      const meta: Record<string, string[]> = {}
      for (const element of document.querySelectorAll('meta[property], meta[name]')) {
        const key = element.getAttribute('property') ?? element.getAttribute('name') ?? ''
        ;(meta[key] ??= []).push(element.getAttribute('content') ?? '')
      }
      return {
        title: document.title,
        robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') ?? null,
        description: document.querySelector('meta[name="description"]')?.getAttribute('content') ?? null,
        canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null,
        alternates: Object.fromEntries([...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => [link.getAttribute('hreflang') ?? '', link.getAttribute('href') ?? ''])),
        meta,
        jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].map((script) => JSON.parse(script.textContent ?? 'null') as unknown),
        text: document.body.innerText,
      }
    })
    return { status: response?.status() ?? 0, ...found }
  } finally { await page.close() }
}

async function get(page: Page, route: string): Promise<{ status: number; type: string; robots: string; retry: string; body: string }> {
  const response = await page.request.get(shop(route), { maxRedirects: 0 })
  return { status: response.status(), type: response.headers()['content-type'] ?? '', robots: response.headers()['x-robots-tag'] ?? '', retry: response.headers()['retry-after'] ?? '', body: await response.text() }
}

/** The demonstration photos' folder (public/demo-media). This checkout ships none: the folder is absent. */
const DEMO_MEDIA = path.join(process.cwd(), 'public', 'demo-media')

/**
 * One demonstration photo: a file of public/demo-media when the folder exists, else the name the Manager's sign-in page
 * gives its demonstration photo (src/app/(manager)/manager/login/login-photo.ts).
 */
function demoMediaFile(): string {
  const file = existsSync(DEMO_MEDIA) ? readdirSync(DEMO_MEDIA).find((name) => /\.(?:jpe?g|webp|png)$/.test(name)) : undefined
  return file ?? path.basename(LOGIN_PHOTO.src)
}

/** The live store's own refusal of a demonstration photo path (src/proxy.ts), not Next's not-found page. */
const REFUSED_PHOTO = [404, 'Not Found']

// ---- Live mode ----

test.describe('live mode', () => {
  test.describe.configure({ mode: 'serial' })
  test.skip(MODE !== 'live' || !lane.storefront || !STORE, LIVE_LANE)

  const texts = (label: string): DraftTexts => ({
    slug: `essai-${lane.run}-${label}`,
    nameFr: `Bague essai ${label.toUpperCase()}`,
    nameAr: `خاتم تجربة ${label.toUpperCase()}`,
    descriptionFr: `Pièce d'essai ${label.toUpperCase()}, en or jaune, jamais vendue.`,
    descriptionAr: `قطعة تجربة ${label.toUpperCase()}، لا تُباع.`,
  })
  const pieces: Record<string, { id: number; texts: DraftTexts; reference: string }> = {}
  // A's collection, public once A is listed.
  let collectionKey: string | undefined

  test('L1 · robots.txt, sitemap.xml, no English, no demonstration photo; each home\'s head', async ({ page, browser }) => {
    const robots = await get(page, '/robots.txt')
    expect([robots.status, robots.type, robots.body]).toEqual([200, 'text/plain; charset=utf-8', `User-agent: *\nAllow: /\nDisallow: /en\n\nSitemap: ${live('/sitemap.xml')}\n`])
    const sitemap = await get(page, '/sitemap.xml')
    expect([sitemap.status, sitemap.type]).toEqual([200, 'application/xml; charset=utf-8'])
    expect([...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]), 'no piece is published yet: the homes only').toEqual([live('/fr'), live('/ar')])
    for (const route of ['/en', '/en/vitrine/rings', '/en/vitrine/new-arrivals/liste', '/en/collections']) expect((await get(page, route)).status, route).toBe(404)
    const photo = demoMediaFile()
    // The proxy refuses the path itself (its plain « Not Found »), so the check holds whether or not the file exists.
    const refusal = async (route: string) => { const answer = await get(page, route); return [answer.status, answer.body] }
    expect(await refusal(`/demo-media/${photo}`), 'a live store never serves the demonstration photos').toEqual(REFUSED_PHOTO)
    // Nor under another spelling of the path that Next decodes to the same file.
    for (const route of [`/%64emo-media/${photo}`, `/demo-media%2F${photo}`, `/DEMO-MEDIA/${photo}`]) expect(await refusal(route), route).toEqual(REFUSED_PHOTO)

    const context = await crawler(browser)
    try {
      for (const locale of ['fr', 'ar'] as const) {
        const name = locale === 'ar' ? STORE!.nameAr : STORE!.nameFr
        const head = await read(context, shop(`/${locale}`))
        expect(head.status).toBe(200)
        expect(head.title).toBe(name)
        expect(head.robots).toBe('index, follow')
        expect(head.canonical).toBe(live(`/${locale}`))
        expect(head.alternates).toEqual({ fr: live('/fr'), ar: live('/ar'), 'x-default': live('/fr') })
        expect(head.meta['og:url']).toEqual([live(`/${locale}`)])
        expect(head.meta['og:site_name']).toEqual([name])
        expect(head.meta['og:title']).toEqual([name])
        expect(head.meta['og:type']).toEqual(['website'])
        expect(head.meta['twitter:card']).toEqual(['summary'])
        expect(head.jsonLd, 'the catalogue publishes no structured data').toEqual([])
        expect(DEMONSTRATION.exec(`${head.title}\n${head.text}`)?.[0], `${locale}: no demonstration wording`).toBeUndefined()
      }
      const english = await read(context, shop('/en'))
      expect(english.status).toBe(404)
      expect(english.robots).toContain('noindex')
      expect(english.canonical).toBeNull()
      // The display windows have no page of their own any more: their former addresses are missing pages, never indexed.
      for (const route of ['/fr/vitrine/rings', '/ar/vitrine/new-arrivals', '/fr/vitrine/new-arrivals/liste']) {
        const missing = await read(context, shop(route))
        expect([missing.status, missing.canonical, missing.alternates], route).toEqual([404, null, {}])
        expect(missing.robots, route).toContain('noindex')
        // Their title is checked in L4, so that a missing title does not stop the serial checks that follow.
      }
    } finally { await context.close() }

    // The live frame: no demonstration notice, the live purchase line.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(shop('/fr'))
    await expect(page.locator('.cat-notice')).toHaveCount(0)
    await expect(page.getByText('Pas d\'achat en ligne.', { exact: true })).toBeVisible()
    await expect(page.locator('a.cat-wordmark')).toHaveText(STORE!.nameFr)
  })

  // In live mode the homes' descriptions (meta, og:description, twitter:description) are the catalogue's neutral lead,
  // never the demonstration description of the layout.
  test('L1b · the homes\' descriptions carry no demonstration wording', async ({ browser }) => {
    const context = await crawler(browser)
    try {
      for (const locale of ['fr', 'ar'] as const) {
        const head = await read(context, shop(`/${locale}`))
        expect(head.status).toBe(200)
        const described = [head.description ?? '', ...(head.meta['og:description'] ?? []), ...(head.meta['twitter:description'] ?? [])].join('\n')
        expect(DEMONSTRATION.exec(described)?.[0], `${locale}: no demonstration wording in the descriptions`).toBeUndefined()
      }
    } finally { await context.close() }
  })

  // While no collection is public, /fr/collections and /ar/collections are not indexed, as the sitemap does not list them
  // (src/lib/seo.ts: a page is indexable exactly when the sitemap lists it). Must run before L2 publishes a piece (its
  // collection becomes public).
  test('L1c · the collections page is not indexed while no collection is public', async ({ browser }) => {
    const context = await crawler(browser)
    try {
      for (const route of ['/fr/collections', '/ar/collections']) {
        const unindexed = await read(context, shop(route))
        expect([unindexed.status, unindexed.robots, unindexed.canonical, unindexed.alternates], route).toEqual([200, 'noindex, follow', null, {}])
      }
    } finally { await context.close() }
  })

  test('L2 · a published demonstration reference closes the whole store; a live one lists the piece, never a hidden or unpublished one', async ({ page, browser }) => {
    test.setTimeout(600_000)
    await signIn(page)
    const fixture = await fixtureConnection()
    const visitor = await browser.newPage()
    try {
      for (const label of ['a', 'b', 'c']) {
        const draft = texts(label)
        const id = await createDraft(page, draft)
        await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 250,00', altPrefix: `Photo essai ${label.toUpperCase()}` })
        pieces[label] = { id, texts: draft, reference: `ESSAI-${lane.run}-${label.toUpperCase()}` }
      }
      // A: published as the Manager publishes it, with its DEMO-CMS reference.
      await publish(page, pieces.a.id, pieces.a.texts.nameFr)
      const [{ stable_id: written, media }] = await db.rows<{ stable_id: string; media: number }>('SELECT stable_id, primary_media_id AS media FROM public.jewelry_products WHERE id = $1', [pieces.a.id])
      expect(written, 'every definer writes a demonstration reference').toMatch(/^DEMO-CMS-/)
      expect((await get(page, `/jewelry-media/${media}`)).status, 'a live store never serves a demonstration piece\'s photo').toBe(404)
      const closed = await visitor.goto(shop('/fr'))
      expect(closed?.status(), 'the live store fails closed, whole').toBe(500)
      expect(DEMONSTRATION.exec(await visitor.locator('body').innerText())?.[0]).toBeUndefined()
      // 503 with Retry-After while closed, as the sitemap; the body still disallows everything.
      const closedRobots = await get(page, '/robots.txt')
      expect([closedRobots.status, closedRobots.retry, closedRobots.body]).toEqual([503, '3600', 'User-agent: *\nDisallow: /\n'])
      const unavailable = await get(page, '/sitemap.xml')
      expect([unavailable.status, unavailable.retry]).toEqual([503, '3600'])

      // Fixture step outside the application (there is no live reference scheme yet): A gets its live reference.
      await fixture.query('UPDATE public.jewelry_products SET stable_id = $1 WHERE id = $2', [pieces.a.reference, pieces.a.id])
      expect((await visitor.goto(shop('/fr')))?.status()).toBe(200)
      const photo = await get(page, `/jewelry-media/${media}`)
      expect([photo.status, photo.type], 'the listed piece\'s photo reaches anyone, as its catalogue lists it').toEqual([200, 'image/jpeg'])
      await expect(visitor.locator(`a.cat-card__link[href="${product('fr', pieces.a.texts.slug)}"]`).first()).toBeAttached()
      // B: published (and listed), then hidden (a draft again). C: never published.
      await publish(page, pieces.b.id, pieces.b.texts.nameFr)
      // Publishing writes a demonstration reference again (every definer does): the store closes until B, too, gets its
      // live reference by the fixture step.
      expect((await get(page, '/sitemap.xml')).status, 'B published with its DEMO-CMS reference closes the store').toBe(503)
      await fixture.query('UPDATE public.jewelry_products SET stable_id = $1 WHERE id = $2', [pieces.b.reference, pieces.b.id])
      const listed = await get(page, '/sitemap.xml')
      expect([listed.status, listed.body.includes(`<loc>${live(product('fr', pieces.b.texts.slug))}</loc>`)], 'B is listed while published').toEqual([200, true])
      await hide(page, pieces.b.id, pieces.b.texts.nameFr)

      // A's collection (published) is public now, so the collections page and its own page are listed; no other
      // collection (a draft, an unpublished one, one without a listed piece) ever is.
      const [{ key, status }] = await db.rows<{ key: string; status: string }>('SELECT c.stable_id AS key, c._status AS status FROM public.jewelry_products p JOIN public.jewelry_collections c ON c.id = p.collection_id WHERE p.id = $1', [pieces.a.id])
      expect(status, 'A is filed in a published collection').toBe('published')
      collectionKey = key
      const collectionPage = (locale: string) => `/${locale}/collections/${key}`
      const sitemap = await get(page, '/sitemap.xml')
      expect(sitemap.status).toBe(200)
      expect([...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([
        live('/fr'), live('/ar'), live(product('fr', pieces.a.texts.slug)), live(product('ar', pieces.a.texts.slug)),
        live('/fr/collections'), live('/ar/collections'), live(collectionPage('fr')), live(collectionPage('ar')),
      ])
      expect(sitemap.body).toContain(`<xhtml:link rel="alternate" hreflang="x-default" href="${live(collectionPage('fr'))}"/>`)
      expect(sitemap.body).not.toContain(pieces.b.texts.slug)
      expect(sitemap.body).not.toContain(pieces.c.texts.slug)
      const others = await db.rows<{ key: string }>('SELECT c.stable_id AS key FROM public.jewelry_collections c WHERE c.stable_id IS NOT NULL AND c.stable_id <> $1', [key])
      for (const other of others) expect(sitemap.body, `collection ${other.key} is not public`).not.toContain(`/collections/${other.key}<`)

      for (const label of ['b', 'c']) {
        const [{ media: other }] = await db.rows<{ media: number }>('SELECT primary_media_id AS media FROM public.jewelry_products WHERE id = $1', [pieces[label].id])
        expect((await get(page, `/jewelry-media/${other}`)).status, `${label}: a hidden or unpublished piece's photo stays private`).toBe(404)
      }
      const context = await crawler(browser)
      try {
        for (const locale of ['fr', 'ar'] as const) {
          const name = locale === 'ar' ? STORE!.nameAr : STORE!.nameFr
          const pieceName = locale === 'ar' ? pieces.a.texts.nameAr : pieces.a.texts.nameFr
          const description = locale === 'ar' ? pieces.a.texts.descriptionAr : pieces.a.texts.descriptionFr
          const head = await read(context, shop(product(locale, pieces.a.texts.slug)))
          expect(head.status).toBe(200)
          expect(head.title).toBe(`${pieceName} · ${name}`)
          expect(head.description).toBe(description)
          expect(head.robots).toBe('index, follow')
          expect(head.canonical).toBe(live(product(locale, pieces.a.texts.slug)))
          expect(head.alternates).toEqual({ fr: live(product('fr', pieces.a.texts.slug)), ar: live(product('ar', pieces.a.texts.slug)), 'x-default': live(product('fr', pieces.a.texts.slug)) })
          expect(head.meta['og:url']).toEqual([live(product(locale, pieces.a.texts.slug))])
          expect(head.meta['og:description']).toEqual([description])
          expect(head.meta['twitter:card']).toEqual(['summary'])
          expect(head.jsonLd, 'the catalogue publishes no structured data').toEqual([])
          expect(DEMONSTRATION.exec(`${head.title}\n${head.text}`)?.[0], `${locale}: no demonstration wording`).toBeUndefined()
          for (const slug of [pieces.b.texts.slug, pieces.c.texts.slug]) {
            const hidden = await read(context, shop(product(locale, slug)))
            expect([hidden.status, hidden.robots, hidden.canonical, hidden.jsonLd], `${locale} ${slug}`).toEqual([404, 'noindex', null, []])
            // Their title is checked in L4.
          }
        }
        // The collections page and A's collection are indexable, with their canonical URLs and alternates.
        for (const locale of ['fr', 'ar'] as const) {
          for (const route of ['/collections', `/collections/${key}`]) {
            const head = await read(context, shop(`/${locale}${route}`))
            expect([head.status, head.robots, head.canonical], `${locale}${route}`).toEqual([200, 'index, follow', live(`/${locale}${route}`)])
            expect(head.alternates, `${locale}${route}`).toEqual({ fr: live(`/fr${route}`), ar: live(`/ar${route}`), 'x-default': live(`/fr${route}`) })
            expect(head.meta['og:url'], `${locale}${route}`).toEqual([live(`/${locale}${route}`)])
            expect(DEMONSTRATION.exec(`${head.title}\n${head.text}`)?.[0], `${locale}${route}: no demonstration wording`).toBeUndefined()
          }
        }
        for (const other of others) {
          const closedCollection = await read(context, shop(`/fr/collections/${other.key}`))
          expect([closedCollection.status, closedCollection.robots, closedCollection.canonical], `collection ${other.key}`).toEqual([404, 'noindex', null])
        }
      } finally { await context.close() }

      // The piece's page in the live frame: its collection, the live purchase line, no demonstration notice.
      await visitor.setViewportSize({ width: 1440, height: 900 })
      await visitor.goto(shop(product('fr', pieces.a.texts.slug)))
      await expect(visitor.locator(`.cat-facts a[href="/fr/collections/${key}"]`)).toBeVisible()
      await expect(visitor.locator('.cat-notice')).toHaveCount(0)
      await expect(visitor.getByText('Pas d\'achat en ligne.', { exact: true })).toBeVisible()
    } finally {
      await visitor.close()
      await fixture.end()
    }
  })

  test('L3 · French and Arabic live pages at five widths: no overflow, axe at 390 and 1440, the keyboard reaches the piece\'s collection', async ({ page }) => {
    test.setTimeout(600_000)
    const slug = pieces.a?.texts.slug
    test.skip(!slug, 'needs L2\'s published piece')
    for (const locale of ['fr', 'ar'] as const) {
      const collections = collectionKey ? [`/${locale}/collections`, `/${locale}/collections/${collectionKey}`] : []
      for (const route of [`/${locale}`, product(locale, slug!), ...collections]) {
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 })
          expect((await page.goto(shop(route)))?.status(), `${route} ${width}`).toBe(200)
          await page.waitForLoadState('networkidle')
          const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
          expect(scroll, `${route} at ${width} px: no horizontal overflow`).toBeLessThanOrEqual(client)
          expect(DEMONSTRATION.exec(await page.locator('body').innerText())?.[0], `${route} ${width}`).toBeUndefined()
          // Every photo is shown: loaded, not a broken image (the catalogue and the photo delivery agree on live references).
          const photos = await page.evaluate(async () => {
            const images = [...document.querySelectorAll<HTMLImageElement>('img[src*="/jewelry-media/"]')]
            await Promise.all(images.map((image) => image.decode().catch(() => undefined)))
            return images.map((image) => ({ src: image.getAttribute('src'), loaded: image.complete && image.naturalWidth > 0 }))
          })
          expect(photos.length, `${route} ${width}: the piece's photo is on the page`).toBeGreaterThan(0)
          expect(photos.filter((photo) => !photo.loaded), `${route} ${width}: every photo loads`).toEqual([])
          await page.screenshot({ path: test.info().outputPath(`live-${route.replaceAll('/', '-').slice(1)}-${width}.png`), fullPage: true })
          if (width === 390 || width === 1440) {
            const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
            expect(violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`), `${route} ${width}`).toEqual([])
          }
        }
      }
    }
    // The keyboard: from the top of the piece's page, Tab reaches its collection link, with a visible focus.
    test.skip(!collectionKey, 'needs L2\'s public collection')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(shop(product('fr', slug!)))
    const target = `/fr/collections/${collectionKey}`
    let reached = false
    for (let presses = 0; presses < 60 && !reached; presses++) {
      await page.keyboard.press('Tab')
      reached = await page.evaluate((href) => document.activeElement?.getAttribute('href') === href, target)
    }
    expect(reached, 'Tab reaches the collection link').toBe(true)
    expect(await page.evaluate(() => { const element = document.activeElement!; return getComputedStyle(element).outlineStyle !== 'none' || getComputedStyle(element).boxShadow !== 'none' }), 'a visible focus indicator').toBe(true)
  })

  // L1's missing addresses and L2's hidden and unpublished pieces: a live 404 has its title. Last, so that a missing
  // title does not stop the serial live checks above.
  test('L4 · a live missing page has its title: former display-window addresses, a hidden and an unpublished piece', async ({ browser }) => {
    const context = await crawler(browser)
    try {
      for (const route of ['/fr/vitrine/rings', '/fr/vitrine/new-arrivals/liste']) {
        const missing = await read(context, shop(route))
        expect(missing.status, route).toBe(404)
        expect.soft(missing.title, `${route}: a live 404 has its title`).toBe('Page introuvable')
      }
      expect([pieces.b, pieces.c].every(Boolean), 'L2\'s hidden and unpublished pieces').toBe(true)
      for (const label of ['b', 'c']) {
        const hidden = await read(context, shop(product('fr', pieces[label].texts.slug)))
        expect(hidden.status, label).toBe(404)
        expect.soft(hidden.title, `${label}: a live 404 has its title`).toBe('Page introuvable')
      }
    } finally { await context.close() }
  })
})

// ---- Demonstration mode (the default) ----

test.describe('demonstration mode', () => {
  test.skip(MODE !== 'demonstration' || !lane.storefront, 'needs the integrated lane in its default mode: npm run test:e2e -- --lane-storefront')

  test('D1 · no robots.txt or sitemap.xml, noindex and no search head, no English, the demonstration notice', async ({ page, browser }) => {
    for (const route of ['/robots.txt', '/sitemap.xml']) {
      const answer = await get(page, route)
      expect([answer.status, answer.robots], route).toEqual([404, 'noindex'])
    }
    // Demonstration mode lets the photo path through: the file when the checkout has it, else Next's own not-found page
    // (never the live store's refusal).
    const photo = await get(page, `/demo-media/${demoMediaFile()}`)
    if (existsSync(DEMO_MEDIA)) expect(photo.status, 'the demonstration photo').toBe(200)
    else expect([photo.status, photo.body === REFUSED_PHOTO[1], photo.type.startsWith('text/html')], 'no demonstration photo in this checkout: Next\'s not-found page').toEqual([404, false, true])
    expect((await get(page, '/en')).status, 'the catalogue has no English pages').toBe(404)
    const context = await crawler(browser)
    try {
      for (const locale of ['fr', 'ar'] as const) {
        const head = await read(context, shop(`/${locale}`))
        expect(head.status).toBe(200)
        expect(head.robots, locale).toBe('noindex, nofollow')
        expect([head.canonical, head.alternates, head.jsonLd, head.meta['og:title'], head.meta['twitter:card']], locale).toEqual([null, {}, [], undefined, undefined])
        expect(head.title, locale).toMatch(locale === 'ar' ? /\(عرض تجريبي\)$/ : /\(démonstration\)$/)
      }
      // A demonstration 404 is titled as one, with its qualifier.
      const missing = await read(context, shop('/fr/vitrine/nope'))
      expect(missing.status).toBe(404)
      expect(missing.title).toBe('Page introuvable (démonstration)')
    } finally { await context.close() }
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(shop('/fr'))
    await expect(page.locator('.cat-notice')).toHaveText('Démonstration · bijoux, prix et images fictifs')
    await expect(page.getByText('Pas d\'achat en ligne. Prix et caractéristiques fictifs.', { exact: true })).toBeVisible()
  })
})
