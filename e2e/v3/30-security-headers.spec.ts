import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'

import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import sharp from 'sharp'

import { insertNativeOwner } from '../../scripts/native-owner'
import { contentSecurityPolicy, inlineScriptHashes, securityHeaders } from '../../src/cms/security-headers'
import { annotateTopology, catalogueCard, completeDraft, createDraft, Db, FRENCH, lane, openEditor, publish, signIn, type DraftTexts } from '../native/support'
import { fixtureConnection, ownerCredentials, sessionIds } from './fixture'

// The security headers, through the running lane: the Manager (`next dev`, whose policy also allows 'unsafe-eval', or
// with --lane-manager-production its production build under `npm start`) and the storefront (`npm start`).
//
// - H1, H2: every page type of the Manager and of the public catalogue, in a real browser, with a collector of Content
//   Security Policy violations in every frame (the `securitypolicyviolation` event and the console's CSP lines) and of
//   uncaught page errors. Each answer carries exactly the headers src/cms/security-headers.ts computes for it; every
//   script of the server's HTML carries the answer's nonce or is a listed hashed inline script; the page hydrates. The
//   photo editor's blob: preview shows. The catalogue reads with every JavaScript bundle refused, and its dark palette
//   follows the system setting without any script. (The private previews, the homepage editor and the storefront's
//   theme switch and contact dialogs were removed: no page frames another any more.)
// - A: the 28 authentication checks over HTTP on V3, with the session cookie's attributes and its absolute lifetime
//   read in the database. The lockout runs on a temporary owner the run's superuser inserts and deletes (a fixture step
//   outside the application), never on the lane's owner, so 99-auth-sessions still signs in.
//
// The browser checks run the Manager in French; the HTTP checks send no language cookie, so the Manager answers in its
// English default.

test.use({ storageState: FRENCH })

const MODE = process.env.DJS_NATIVE_E2E_STORE_MODE === 'live' ? 'live' as const : 'demonstration' as const
/** The Manager runs as a production build (`next start`) with --lane-manager-production, else under `next dev`. */
const MANAGER_DEVELOPMENT = process.env.DJS_V3_E2E_MANAGER_PRODUCTION !== '1'
/** Next's redirect from a streamed page: an in-band refresh to the login page. */
const IN_BAND_LOGIN = /http-equiv="refresh"[^>]*url=\/manager\/login/i
/** The signed-in shell's sign-out entry, in the English default (the HTTP checks send no language cookie). */
const SIGNED_IN_SHELL = 'Sign out'

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

// ---- The browser checks ----

type Watch = { violations: string[]; errors: string[] }

/** Collects every CSP violation of every frame of the context, and every uncaught page error. */
async function watch(context: BrowserContext): Promise<Watch> {
  const found: Watch = { violations: [], errors: [] }
  await context.exposeBinding('__cspViolation', ({ frame }, text: string) => { found.violations.push(`${frame.url()}: ${text}`) })
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { __cspViolation?: (text: string) => void }).__cspViolation
      report?.(`${event.effectiveDirective} blocked ${event.blockedURI || 'inline'} at ${event.sourceFile}:${event.lineNumber} (${event.disposition})`)
    })
  })
  context.on('console', (message) => { if (/Content[- ]Security[- ]Policy/i.test(message.text())) found.violations.push(`console: ${message.text()}`) })
  context.on('weberror', (error) => { found.errors.push(error.error().message) })
  return found
}

/** The scripts of the server's HTML that neither carry the answer's nonce nor are a hashed inline script it lists. */
function scriptsOutsidePolicy(html: string, csp: string): string[] {
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1]
  const hashes = new Set([...csp.matchAll(/'sha256-([^']+)'/g)].map((match) => match[1]))
  const outside: string[] = []
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="application\/ld\+json"/.test(attributes)) continue
    if (nonce && attributes.includes(`nonce="${nonce}"`)) continue
    if (!/\bsrc=/.test(attributes) && hashes.has(createHash('sha256').update(body).digest('base64'))) continue
    outside.push(`<script${attributes}>${body.slice(0, 80)}`)
  }
  return outside
}

type Served = { identity: 'manager' | 'storefront'; mode: 'demonstration' | 'live'; development: boolean }

/** Opens a page and checks its answer's headers, its server HTML's scripts and its hydration; returns its status. */
async function visit(page: Page, route: string, served: Served): Promise<number> {
  const response = await page.goto(route)
  if (!response) throw new Error(`${route}: no answer`)
  const path = new URL(page.url()).pathname
  const headers = response.headers()
  const csp = headers['content-security-policy'] ?? ''
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? ''
  const hashes = await inlineScriptHashes()
  expect(csp, `${route}: the policy`).toBe(contentSecurityPolicy({ nonce, hashes, development: served.development, https: false }))
  expect(csp, `${route}: no page may be framed`).toContain("frame-ancestors 'none'")
  expect(headers['x-frame-options'], `${route}: no page may be framed`).toBe('DENY')
  const expected = securityHeaders({ identity: served.identity, mode: served.mode, path, https: false, secureOrigins: false, development: served.development }, nonce, hashes)
  for (const [name, value] of Object.entries(expected)) expect(headers[name.toLowerCase()], `${route}: ${name}`).toBe(value)
  if (!('Strict-Transport-Security' in expected)) expect(headers['strict-transport-security'], `${route}: no HSTS`).toBeUndefined()
  expect(scriptsOutsidePolicy(await response.text(), csp), `${route}: every script of the server's HTML carries the nonce or a listed hash`).toEqual([])
  await page.waitForFunction(() => (window as unknown as { next?: { appDir?: boolean } }).next?.appDir === true, null, { timeout: 60_000 })
  return response.status()
}

const fictionalJpeg = (side: number) => sharp({ create: { width: side, height: side, channels: 3, background: { r: 176, g: 150, b: 112 } } }).jpeg({ quality: 70 }).toBuffer()

test.describe('security headers in the browser', () => {
  test.describe.configure({ mode: 'serial' })
  const piece: { id?: number; slug?: string } = {}

  test('H1 · every Manager page type under the policy: no violation, no page error, the photo preview shows', async ({ browser }) => {
    test.setTimeout(900_000)
    const context = await browser.newContext({ baseURL: lane.managerOrigin, storageState: FRENCH })
    const found = await watch(context)
    const page = await context.newPage()
    const statuses: Record<string, number> = {}
    const manager: Served = { identity: 'manager', mode: 'demonstration', development: MANAGER_DEVELOPMENT }
    try {
      statuses['/manager/login'] = await visit(page, '/manager/login', manager)
      await signIn(page)
      if (MODE === 'live') {
        // Live lane: the piece e2e/v3/29 published and gave a live reference (publishing another would close the store).
        const [listed] = await db.rows<{ id: number; slug: string }>('SELECT id, slug FROM public.jewelry_products WHERE slug = $1', [`essai-${lane.run}-a`])
        Object.assign(piece, listed ?? {})
      } else {
        const texts: DraftTexts = {
          slug: `essai-${lane.run}-en-tetes`,
          nameFr: 'Bague essai en-têtes',
          nameAr: 'خاتم تجربة الترويسات',
          descriptionFr: 'Pièce d\'essai des en-têtes, en or jaune, jamais vendue.',
          descriptionAr: 'قطعة تجربة للترويسات، لا تُباع.',
        }
        piece.id = await createDraft(page, texts)
        // e2e/v3/21 leaves a free library photo whose file it removed on purpose; skip it.
        const [photo] = (await db.freePhotos(4)).filter((each) => existsSync(path.join(lane.mediaDirectory, each.filename)))
        await completeDraft(page, piece.id, { photos: [photo], price: '980,00', altPrefix: 'Photo essai en-têtes' })
        if (lane.storefront) { await publish(page, piece.id, texts.nameFr); piece.slug = texts.slug }
      }
      const id = piece.id ?? (await db.rows<{ id: number }>('SELECT id FROM public.jewelry_products ORDER BY id DESC LIMIT 1'))[0]?.id
      expect(id, 'a product to open').toBeTruthy()
      const collection = (await db.publishedCollections())[0]?.id
      const routes = [
        '/manager', '/manager/new', `/manager/${id}`, `/manager/${id}/edit`, `/manager/${id}/history`, `/manager/${id}/calculated-price`,
        '/manager/collections', ...(collection ? [`/manager/collections/${collection}`] : []), '/manager/photos', '/manager/dashboard',
        '/manager/pricing', '/manager/gold-rates', '/manager/exchange-rates', '/manager/currency', '/manager/price-rounding',
        '/manager/settings', '/manager/settings/installation', '/manager/settings/identite', '/manager/settings/region', '/manager/settings/compte',
      ]
      for (const route of routes) {
        statuses[route] = await visit(page, route, manager)
        expect(statuses[route], `${route} answers`).toBe(200)
      }
      test.info().annotations.push({ type: 'statuses', description: JSON.stringify(statuses) })

      // The photo editor previews a chosen file through a blob: URL (img-src blob:) before it is sent.
      await openEditor(page, id!)
      await page.locator('.v2-upload__choose input[type=file]').first().setInputFiles({ name: `demo-${lane.run}-headers.jpg`, mimeType: 'image/jpeg', buffer: await fictionalJpeg(900) })
      const preview = page.locator('img[src^="blob:"]').first()
      await expect(preview, 'the chosen file is previewed').toBeVisible({ timeout: 60_000 })
      expect(await preview.evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth > 0, () => false)), 'the blob: preview loads').toBe(true)

      expect(found.violations, 'no Content Security Policy violation on any Manager page').toEqual([])
      expect(found.errors, 'no uncaught page error').toEqual([])
    } finally { await context.close() }
  })

  test('H2 · every catalogue page type under the policy: no violation, navigation to a piece; it reads without any bundle, dark without any script', async ({ browser }) => {
    test.setTimeout(600_000)
    test.skip(!lane.storefront, 'needs the integrated lane: npm run test:e2e -- --lane-storefront')
    const storefront: Served = { identity: 'storefront', mode: MODE, development: false }
    const context = await browser.newContext({ baseURL: lane.storefrontOrigin })
    const found = await watch(context)
    const page = await context.newPage()
    const statuses: Record<string, number> = {}
    try {
      const routes = ['/fr', '/ar', '/fr/vitrine/nope']
      if (piece.slug) routes.push(`/fr/vitrine/new-arrivals/bijou/${piece.slug}`, `/ar/vitrine/new-arrivals/bijou/${piece.slug}`)
      // The collections index in both languages (its empty state when none is public).
      routes.push('/fr/collections', '/ar/collections')
      for (const route of routes) {
        statuses[route] = await visit(page, route, storefront)
        expect(statuses[route], route).toBe(route === '/fr/vitrine/nope' ? 404 : 200)
      }
      // …and a collection page, when the index lists one (French and Arabic: the same key).
      await page.goto('/fr/collections')
      const listed = (await page.locator('main a[href^="/fr/collections/"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')))).filter((href): href is string => href !== null)
      test.info().annotations.push({ type: 'collection pages under the policy', description: listed.length > 0 ? listed[0] : 'none listed by the index' })
      for (const route of listed.slice(0, 1).flatMap((href) => [href, href.replace(/^\/fr\//, '/ar/')])) {
        statuses[route] = await visit(page, route, storefront)
        expect(statuses[route], route).toBe(200)
      }
      test.info().annotations.push({ type: 'statuses', description: JSON.stringify(statuses) })
      // Navigation from the catalogue to a piece, under the same policy.
      await page.goto('/fr')
      await page.waitForFunction(() => (window as unknown as { next?: { appDir?: boolean } }).next?.appDir === true)
      if (piece.slug) {
        await catalogueCard(page, piece.slug).first().click()
        await expect(page).toHaveURL(new RegExp(`/bijou/${piece.slug}$`))
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      }
      expect(found.violations, 'no Content Security Policy violation on any storefront page').toEqual([])
      expect(found.errors, 'no uncaught page error').toEqual([])
    } finally { await context.close() }

    // The catalogue needs no script: with every JavaScript bundle refused, its pages read, and the dark palette follows
    // the system setting through CSS alone (src/app/[locale]/catalogue.css); the light one otherwise.
    for (const [colorScheme, background] of [['dark', '#15110d'], ['light', '#f3efe8']] as const) {
      const bare = await browser.newContext({ baseURL: lane.storefrontOrigin, colorScheme })
      try {
        await bare.route('**/_next/static/**/*.js', (route) => route.abort())
        const page = await bare.newPage()
        for (const route of ['/fr', ...(piece.slug ? [`/fr/vitrine/new-arrivals/bijou/${piece.slug}`] : [])]) {
          expect((await page.goto(route))?.status(), route).toBe(200)
          await expect(page.getByRole('heading', { level: 1 }), `${route}: the page reads without any bundle`).toBeVisible()
          expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cat-bg').trim()), `${route}: the ${colorScheme} palette without any script`).toBe(background)
        }
      } finally { await bare.close() }
    }
  })
})

// ---- The authentication checks over HTTP on V3 ----

type Answer = { status: number; headers: Headers; text: string }
const json = (answer: Answer): unknown => { try { return JSON.parse(answer.text) as unknown } catch { return answer.text } }

async function send(route: string, init: { method?: string; origin?: string; cookie?: string; body?: unknown } = {}): Promise<Answer> {
  const headers: Record<string, string> = {}
  if (init.origin) headers.origin = init.origin
  if (init.cookie) headers.cookie = init.cookie
  if (init.cookie && !init.origin && (init.method ?? 'GET') === 'GET') headers['sec-fetch-site'] = 'same-origin'
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${lane.managerOrigin}${route}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), redirect: 'manual' })
  const answer = { status: response.status, headers: response.headers, text: await response.text() }
  // Every answer, refusals included, carries the security headers.
  expect(answer.headers.get('content-security-policy'), `${route}: a policy`).toMatch(/^default-src 'self'; script-src 'self' 'nonce-/)
  expect(answer.headers.get('x-content-type-options'), `${route}: nosniff`).toBe('nosniff')
  return answer
}

/** A Manager page reached with a live session: the signed-in shell, no redirect to the login page. */
const reachesManager = (answer: Answer) => answer.status === 200 && answer.text.includes(SIGNED_IN_SHELL) && !IN_BAND_LOGIN.test(answer.text)
/** A Manager page refused: a redirect to the login page (HTTP or in-band), never the signed-in shell. */
function deniedToManager(answer: Answer): boolean {
  if ([302, 303, 307].includes(answer.status)) return (answer.headers.get('location') ?? '').includes('/manager/login')
  return answer.status === 200 && IN_BAND_LOGIN.test(answer.text) && !answer.text.includes(SIGNED_IN_SHELL)
}
const retired = (answer: Answer, what: string) => expect([answer.status, answer.text], `${what}: the runtime boundary's 404`).toEqual([404, 'Unavailable'])
const originRefused = (answer: Answer, what: string) => expect([answer.status, json(answer)], `${what}: the request gate's refusal`).toEqual([403, { error: 'Invalid origin' }])

test('A · the 28 authentication checks over HTTP on V3: cookie attributes, absolute lifetime, origin gate, retired routes, lockout, sign-out', async () => {
  test.setTimeout(300_000)
  const origin = lane.managerOrigin
  const owner = ownerCredentials()
  const fixture = await fixtureConnection()
  const ownSessions: string[] = []
  let temporaryOwner = 0
  const step = (number: number, title: string, body: () => Promise<void>) => test.step(`${String(number).padStart(2, '0')} ${title}`, body)
  try {
    const before = await sessionIds(db)
    const temporaryEmail = `lockout-${randomUUID()}@maison-ondaine.invalid`
    const temporaryPassword = randomBytes(24).toString('base64url')
    temporaryOwner = await insertNativeOwner(fixture, temporaryEmail, temporaryPassword)

    let setCookie = ''
    await step(1, 'owner login from the configured origin', async () => {
      const login = await send('/manager/api/auth/login', { method: 'POST', origin, body: owner })
      expect(login.status).toBe(200)
      setCookie = login.headers.getSetCookie().find((entry) => entry.startsWith('payload-token=')) ?? ''
      expect(setCookie, 'the session cookie keeps its name').toMatch(/^payload-token=[^;]+/)
    })
    const cookie = setCookie.split(';')[0]
    const session = (await sessionIds(db)).find((id) => !before.includes(id))
    expect(session, 'the sign-in created a session row').toBeTruthy()
    ownSessions.push(session!)
    await step(2, 'local HTTP cookie attributes', async () => {
      const attributes = setCookie.split(';').slice(1).map((part) => part.trim().split('=')[0].toLowerCase())
      expect(attributes.sort()).toEqual(['expires', 'httponly', 'max-age', 'path', 'samesite'])
      expect(setCookie).toMatch(/; Path=\/(;|$)/)
      expect(setCookie).toMatch(/; SameSite=Lax(;|$)/i)
      expect(setCookie, 'no Secure on a plain-HTTP origin; no Domain').not.toMatch(/; (Secure|Domain)/i)
    })
    const lifetime = async () => (await db.rows<{ seconds: string; expires: string }>('SELECT extract(epoch FROM expires_at - created_at)::text AS seconds, expires_at::text AS expires FROM public.users_sessions WHERE id = $1', [session]))[0]
    const first = await lifetime()
    await step(3, 'eight-hour cookie expiry and absolute session lifetime', async () => {
      // Max-Age is the stored expiry less the answer's clock, floored (src/server/auth/session-cookie.ts).
      const maxAge = Number(/; Max-Age=(\d+)(;|$)/.exec(setCookie)?.[1] ?? 0)
      expect(Math.abs(maxAge - 8 * 60 * 60), 'Max-Age is eight hours (±60 s)').toBeLessThan(60)
      const expires = new Date(/Expires=([^;]+)/i.exec(setCookie)?.[1] ?? '').getTime()
      expect(Math.abs(expires - Date.now() - 8 * 60 * 60 * 1000), 'Expires is eight hours after the sign-in (±60 s)').toBeLessThan(60_000)
      expect(Number(first.seconds), 'the stored session ends eight hours after its creation').toBe(8 * 60 * 60)
    })
    await step(4, 'owner session reaches the Manager', async () => {
      expect(reachesManager(await send('/manager', { cookie }))).toBe(true)
      expect(reachesManager(await send('/manager/settings', { cookie }))).toBe(true)
      expect((await lifetime()).expires, 'using the session does not extend it (absolute lifetime)').toBe(first.expires)
    })
    await step(5, 'anonymous Manager pages redirect to login', async () => {
      // The private store preview this step used to open was removed with the immersive storefront (e2e/v3/25 checks
      // that its address is gone); the Manager's own pages take its place.
      expect(deniedToManager(await send('/manager'))).toBe(true)
      expect(deniedToManager(await send('/manager/settings'))).toBe(true)
    })

    const sceneBody = { stableId: `retired-${randomUUID()}`, sceneKey: 'promotions', orderedProducts: [] }
    await step(6, 'Payload REST write retired, foreign Origin', async () => retired(await send('/api/jewelry-scenes', { method: 'POST', origin: 'https://evil.example', cookie, body: sceneBody }), 'foreign'))
    await step(7, 'Payload REST write retired, missing Origin', async () => retired(await send('/api/jewelry-scenes', { method: 'POST', cookie, body: sceneBody }), 'missing'))
    await step(8, 'Payload REST write retired, allowed Origin', async () => retired(await send('/api/jewelry-scenes', { method: 'POST', origin, cookie, body: sceneBody }), 'allowed'))
    await step(9, 'Payload REST created no record', async () => {
      expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_scenes WHERE stable_id = $1', [sceneBody.stableId]))[0].n).toBe(0)
    })

    const invalidProduct = { slug: 'security-check' }
    const writes = [{ method: 'PUT', route: '/manager/api/products/2147483647' }, { method: 'POST', route: '/manager/api/products' }]
    const products = async () => (await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_products'))[0].n
    const productsBefore = await products()
    await step(10, 'Manager write rejects foreign Origin', async () => {
      for (const { method, route } of writes) originRefused(await send(route, { method, origin: 'https://evil.example', cookie, body: invalidProduct }), `${method} ${route}`)
    })
    await step(11, 'Manager write rejects missing Origin', async () => {
      for (const { method, route } of writes) originRefused(await send(route, { method, cookie, body: invalidProduct }), `${method} ${route}`)
    })
    await step(12, 'Manager write reaches the owner handler from the allowed Origin', async () => {
      const reached: string[] = []
      for (const { method, route } of writes) {
        const withSession = await send(route, { method, origin, cookie, body: invalidProduct })
        expect(withSession.status, `${method} ${route} with the session: the handler's own refusal`).toBeGreaterThanOrEqual(400)
        expect(withSession.status).toBeLessThan(500)
        expect(withSession.status).not.toBe(401)
        expect(json(withSession)).not.toEqual({ error: 'Invalid origin' })
        reached.push(`${method} ${route}: ${withSession.status} ${withSession.text}`)
        const withoutSession = await send(route, { method, origin, body: invalidProduct })
        expect([withoutSession.status, json(withoutSession)], `${method} ${route} without a session`).toEqual([401, { error: 'Sign in as the owner' }])
      }
      expect(await products(), 'no product was created').toBe(productsBefore)
      test.info().annotations.push({ type: 'handler answers', description: reached.join('; ') })
    })
    for (const [number, sent, text] of [[13, 'https://evil.example', 'foreign'], [14, undefined, 'missing'], [15, origin, 'allowed']] as const) {
      await step(number, `Payload admin POST retired, ${text} Origin`, async () => retired(await send('/admin', { method: 'POST', origin: sent, cookie, body: {} }), text))
    }
    await step(16, 'login rejects foreign Origin', async () => {
      const refused = await send('/manager/api/auth/login', { method: 'POST', origin: 'https://evil.example', body: owner })
      originRefused(refused, 'foreign')
      expect(refused.headers.getSetCookie()).toEqual([])
    })
    await step(17, 'login rejects missing Origin', async () => {
      const refused = await send('/manager/api/auth/login', { method: 'POST', body: owner })
      originRefused(refused, 'missing')
      expect(refused.headers.getSetCookie()).toEqual([])
    })
    await step(18, 'first registration retired', async () => retired(await send('/api/users/first-register', { method: 'POST', origin, body: {} }), 'first-register'))
    await step(19, 'public user creation retired', async () => {
      const email = `public-${randomUUID()}@example.invalid`
      retired(await send('/api/users', { method: 'POST', origin, body: { email, password: temporaryPassword } }), 'POST /api/users')
      expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.users WHERE email = $1', [email]))[0].n).toBe(0)
    })
    await step(20, 'expired signed session cannot reach the Manager', async () => {
      // A second session of the owner (so the first stays for 27 and 28), expired by the run's superuser.
      const known = await sessionIds(db)
      const second = await send('/manager/api/auth/login', { method: 'POST', origin, body: owner })
      expect(second.status).toBe(200)
      const secondCookie = (second.headers.getSetCookie().find((entry) => entry.startsWith('payload-token=')) ?? '').split(';')[0]
      const secondSession = (await sessionIds(db)).find((id) => !known.includes(id))
      expect(secondSession).toBeTruthy()
      ownSessions.push(secondSession!)
      expect(reachesManager(await send('/manager', { cookie: secondCookie })), 'control: before its expiry it reaches the Manager').toBe(true)
      await fixture.query("UPDATE public.users_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [secondSession])
      expect(deniedToManager(await send('/manager', { cookie: secondCookie })), 'expired').toBe(true)
    })

    const lockState = async () => {
      const [row] = await db.rows<{ attempts: string | null; lockUntil: Date | null }>('SELECT login_attempts::text AS attempts, lock_until AS "lockUntil" FROM public.users WHERE id = $1', [temporaryOwner])
      return { attempts: Number(row.attempts ?? 0), remaining: row.lockUntil ? new Date(row.lockUntil).getTime() - Date.now() : null }
    }
    for (let attempt = 1; attempt <= 5; attempt++) {
      await step(20 + attempt, `invalid password attempt ${attempt}${attempt === 5 ? ' locks the account' : ''}`, async () => {
        const failed = await send('/manager/api/auth/login', { method: 'POST', origin, body: { email: temporaryEmail, password: 'incorrect-password' } })
        expect([failed.status, json(failed)]).toEqual([401, { error: 'Invalid credentials' }])
        expect(failed.headers.getSetCookie()).toEqual([])
        const state = await lockState()
        expect(state.attempts).toBe(attempt)
        if (attempt < 5) expect(state.remaining, 'not locked yet').toBeNull()
        else expect(state.remaining ?? 0, 'the fifth failure locks the account').toBeGreaterThan(0)
      })
    }
    await step(26, 'correct password refused while the account is locked', async () => {
      const locked = await send('/manager/api/auth/login', { method: 'POST', origin, body: { email: temporaryEmail, password: temporaryPassword } })
      expect([locked.status, json(locked)]).toEqual([401, { error: 'Invalid credentials' }])
      expect(locked.headers.getSetCookie()).toEqual([])
      const state = await lockState()
      expect(Math.abs((state.remaining ?? 0) - 15 * 60 * 1000), 'the stored lock ends in fifteen minutes').toBeLessThan(60_000)
    })
    await step(27, 'logout expires the browser cookie', async () => {
      const logout = await send('/manager/api/auth/logout', { method: 'POST', origin, cookie, body: {} })
      expect(logout.status).toBe(200)
      const cleared = logout.headers.getSetCookie().find((entry) => entry.startsWith('payload-token=')) ?? ''
      expect(cleared).toMatch(/; Max-Age=0(;|$)/)
      expect(new Date(/Expires=([^;]+)/i.exec(cleared)?.[1] ?? '').getTime()).toBeLessThanOrEqual(Date.now())
      expect(cleared).toMatch(/HttpOnly/i)
    })
    await step(28, 'logged-out session cannot be replayed (sequential)', async () => {
      expect(deniedToManager(await send('/manager', { cookie })), 'the old cookie is sent to the login page').toBe(true)
      const write = await send(writes[0].route, { method: writes[0].method, origin, cookie, body: invalidProduct })
      expect([write.status, json(write)]).toEqual([401, { error: 'Sign in as the owner' }])
    })
  } finally {
    if (temporaryOwner) {
      await fixture.query('DELETE FROM public.users_sessions WHERE _parent_id = $1', [temporaryOwner])
      await fixture.query('DELETE FROM public.users WHERE id = $1', [temporaryOwner])
    }
    if (ownSessions.length > 0) await fixture.query('DELETE FROM public.users_sessions WHERE id = ANY($1::text[])', [ownSessions])
    await fixture.end()
  }
})
