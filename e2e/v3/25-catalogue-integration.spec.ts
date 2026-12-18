import { existsSync } from 'node:fs'
import path from 'node:path'

import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

import {
  anonymousContext, annotateTopology, catalogueCard, completeDraft, createDraft, Db, demoTexts, FRENCH, frenchMoney, hide, lane, next, openEditor,
  piecePrice, publish, restoreById, saveEditor, signIn, storefrontProduct, type LibraryPhoto,
} from '../native/support'
import { announced, container } from './fixture'

// The Manager and the public catalogue together on one disposable V3 database, each as its own login: every change
// goes through the Manager's own UI as djs_v3_manager; every public answer comes from the storefront's `npm start` as
// djs_v3_storefront (scripts/run-v3-e2e.ts --lane-storefront). The database is read only to name what the Manager wrote
// (support.ts's Db), and the run's own container is paused once (the outage). Nothing here writes to the database
// directly.
//
// The storefront is a published-only catalogue: the home lists every published piece by display window, a piece has
// its own page (photo, name, price, description, reference and its public collection), and the collections have their
// pages. It has no search, no scene list pages, no English pages and no private preview: those checks of the former
// storefront are not carried over.

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const NO_INTEGRATED = 'needs the integrated lane: npm run test:e2e -- --lane-storefront'
const WIDTHS = [320, 390, 768, 1024, 1440] as const

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })
test.skip(!lane.storefront, NO_INTEGRATED)

const shopUrl = (route: string) => `${lane.storefrontOrigin}${route}`

/** The catalogue home's cards for a piece, in one language (a piece may show in more than one display window). */
async function listed(shop: Page, slug: string, locale: 'fr' | 'ar' = 'fr'): Promise<number> {
  expect((await shop.goto(shopUrl(`/${locale}`)))?.status(), `/${locale}`).toBe(200)
  return catalogueCard(shop, slug, locale).count()
}

/** Status of a request made by the page itself, from its origin (its cookies included). */
async function fetchStatus(page: Page, url: string, init: { method?: string; body?: string } = {}): Promise<{ status: number; type: string; text: string }> {
  return page.evaluate(async ({ target, method, body }) => {
    const response = await fetch(target, { method: method ?? 'GET', body, credentials: 'include', cache: 'no-store', headers: body ? { 'content-type': 'application/json' } : undefined })
    const type = response.headers.get('content-type') ?? ''
    return { status: response.status, type, text: type.startsWith('image/') ? '' : await response.text() }
  }, { target: url, method: init.method, body: init.body })
}

const referenceOf = async (id: number) => (await db.rows<{ stable_id: string }>('SELECT stable_id FROM public.jewelry_products WHERE id = $1', [id]))[0].stable_id
const collectionKey = async (id: number) => (await db.rows<{ stable_id: string }>('SELECT stable_id FROM public.jewelry_collections WHERE id = $1', [id]))[0].stable_id

/** The piece page's collection link (the « Collection » fact). */
const collectionLink = (shop: Page) => shop.locator('.cat-facts a[href*="/collections/"]')

/**
 * Free library photos whose file is still in the run's media folder: 21-collections-settings-media.spec.ts removes one
 * photo's file on purpose (its row stays free), and the Manager rightly refuses a save that names it.
 */
async function freeStoredPhotos(count: number): Promise<LibraryPhoto[]> {
  const free = await db.freePhotos(Math.min(lane.library.length, count + 4)).catch(() => db.freePhotos(count))
  const stored = free.filter((photo) => existsSync(path.join(lane.mediaDirectory, photo.filename))).slice(0, count)
  expect(stored.length, 'free library photos with their file').toBe(count)
  return stored
}

test('a product\'s public life: draft private, published content in the catalogue, an unpublished edit, republication, hiding, restoring, deletion', async ({ page, browser }) => {
  test.setTimeout(600_000)
  await signIn(page)
  const texts = demoTexts('sf-life')
  const id = await createDraft(page, texts)
  const [photo] = await freeStoredPhotos(1)
  await completeDraft(page, id, { photos: [photo], price: '2 468,10' })
  const currency = await db.storeCurrency()
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    await shop.goto(shopUrl('/fr'))
    // Draft: no page, no card in the catalogue, no photo.
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'a complete draft is not public').toBe(404)
    expect(await listed(shop, texts.slug), 'a draft is not in the catalogue').toBe(0)
    expect((await fetchStatus(shop, shopUrl(`/jewelry-media/${photo.id}`))).status, 'a draft\'s photo is private').toBe(404)

    // Published: its page, content, price and photo, in French and Arabic; its card in both catalogues.
    await publish(page, id, texts.nameFr)
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    await expect(shop.locator('h1')).toHaveText(texts.nameFr)
    await expect(shop.locator('main')).toContainText(texts.descriptionFr)
    await expect(piecePrice(shop)).toHaveText(frenchMoney('2 468', '10', currency))
    await expect(shop.locator(`img[src*="/jewelry-media/${photo.id}"]`).first()).toBeAttached()
    expect(await fetchStatus(shop, shopUrl(`/jewelry-media/${photo.id}`)), 'the published photo reaches anyone').toMatchObject({ status: 200, type: 'image/jpeg' })
    expect((await shop.goto(storefrontProduct(texts.slug, 'ar')))?.status()).toBe(200)
    await expect(shop.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(shop.locator('html')).toHaveAttribute('lang', 'ar')
    await expect(shop.locator('h1')).toHaveText(texts.nameAr)
    expect(await listed(shop, texts.slug), 'the French catalogue lists it').toBeGreaterThan(0)
    await expect(catalogueCard(shop, texts.slug).first().locator('.cat-card__name')).toHaveText(texts.nameFr)
    expect(await listed(shop, texts.slug, 'ar'), 'the Arabic catalogue lists it').toBeGreaterThan(0)
    await expect(catalogueCard(shop, texts.slug, 'ar').first().locator('.cat-card__name')).toHaveText(texts.nameAr)

    // An edit saved as a draft is not public; the published content stays until the next publication.
    const renamed = `${texts.nameFr} modifié`
    await openEditor(page, id)
    await next(page)
    await expect(page.getByRole('heading', { name: 'Textes du bijou' })).toBeVisible()
    await page.locator('[name=nameFr]').fill(renamed)
    await saveEditor(page, id)
    await shop.goto(storefrontProduct(texts.slug))
    await expect(shop.locator('h1'), 'an unpublished edit does not reach the storefront').toHaveText(texts.nameFr)
    await listed(shop, texts.slug)
    await expect(catalogueCard(shop, texts.slug).first().locator('.cat-card__name'), 'nor the catalogue').toHaveText(texts.nameFr)
    await publish(page, id, renamed)
    await shop.goto(storefrontProduct(texts.slug))
    await expect(shop.locator('h1'), 'the republished content is public').toHaveText(renamed)
    await listed(shop, texts.slug)
    await expect(catalogueCard(shop, texts.slug).first().locator('.cat-card__name')).toHaveText(renamed)

    // Hidden: no page, no card, no photo.
    await hide(page, id, renamed)
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'a hidden product leaves the storefront').toBe(404)
    expect(await listed(shop, texts.slug), 'and the catalogue').toBe(0)
    expect((await fetchStatus(shop, shopUrl(`/jewelry-media/${photo.id}`))).status, 'its photo is private again').toBe(404)

    // Restoring an earlier version makes a draft, never a publication.
    const earlier = await db.versionWith(id, { nameFr: texts.nameFr })
    expect(earlier, 'an earlier version with the first name').toBeTruthy()
    await restoreById(page, id, earlier!)
    expect((await db.main(id)).status, 'the restore leaves a draft').toBe('draft')
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'a restored draft is not public').toBe(404)
    expect(await listed(shop, texts.slug)).toBe(0)

    // A deleted draft is never exposed.
    const gone = demoTexts('sf-deleted')
    const goneId = await createDraft(page, gone)
    await page.goto(`/manager/${goneId}`)
    await page.getByRole('button', { name: 'Supprimer le brouillon' }).click()
    await page.getByRole('alertdialog', { name: `Supprimer « ${gone.nameFr} » ?` }).getByRole('button', { name: 'Supprimer le brouillon' }).click()
    await expect.poll(async () => (await db.rows('SELECT 1 FROM public.jewelry_products WHERE id = $1', [goneId])).length, { message: 'the draft is deleted' }).toBe(0)
    expect((await shop.goto(storefrontProduct(gone.slug)))?.status()).toBe(404)
    expect(await listed(shop, gone.slug)).toBe(0)
  } finally { await visitor.close() }
})

// The piece page's « Référence » fact is the product's stored reference (jewelry_products.stable_id,
// `Product.reference`), not its address slug.
test('the piece page shows the product\'s stored reference', async ({ page, browser }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('sf-reference')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await freeStoredPhotos(1), price: '640,00' })
  await publish(page, id, texts.nameFr)
  const reference = await referenceOf(id)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    for (const locale of ['fr', 'ar'] as const) {
      expect((await shop.goto(storefrontProduct(texts.slug, locale)))?.status()).toBe(200)
      await expect(shop.locator('main'), `${locale}: the stored reference`).toContainText(reference)
    }
  } finally {
    await visitor.close()
    await hide(page, id, texts.nameFr)
  }
})

// The Manager and the catalogue are two origins (two ports). Every « Voir la vitrine » link of the Manager names the
// catalogue's own origin (the lane gives it to the Manager, src/cms/catalogue-origin.ts): the sidebar, the mobile Plus
// sheet and a published piece's « Voir dans la vitrine ». A relative /fr would land on the Manager's own closed copy.
test('the Manager\'s « Voir la vitrine » links open the catalogue on its own origin', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('sf-links')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await freeStoredPhotos(1), price: '880,00' })
  await publish(page, id, texts.nameFr)
  try {
    // A published piece's page link.
    await page.goto(`/manager/${id}`)
    await expect(page.getByRole('link', { name: 'Voir dans la vitrine' }), 'the piece link names the catalogue origin').toHaveAttribute('href', storefrontProduct(texts.slug))

    // The mobile Plus sheet.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/manager')
    await page.getByRole('navigation', { name: 'Gestion mobile' }).getByRole('button', { name: 'Plus' }).click()
    await expect(page.getByRole('dialog', { name: 'Plus' }).getByRole('link', { name: 'Voir la vitrine' }), 'the Plus sheet link names the catalogue origin').toHaveAttribute('href', shopUrl('/fr'))

    // The sidebar, followed: the catalogue answers 200 on its own origin and lists the piece.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/manager')
    const link = page.getByRole('complementary', { name: 'Navigation du gestionnaire' }).getByRole('link', { name: 'Voir la vitrine' })
    await expect(link, 'the sidebar link names the catalogue origin').toHaveAttribute('href', shopUrl('/fr'))
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.url() === shopUrl('/fr') && response.request().isNavigationRequest()),
      link.click(),
    ])
    expect(answer.status(), 'the catalogue answers the link').toBe(200)
    await expect(page).toHaveURL(shopUrl('/fr'))
    await expect(page.locator('h1')).toHaveText('Catalogue')
    await expect(catalogueCard(page, texts.slug).first().locator('.cat-card__name'), 'the catalogue lists the published piece').toHaveText(texts.nameFr)
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 })
    await hide(page, id, texts.nameFr)
  }
})

test('a published product moved to a renamed collection stays public, and its page names its public collection; invalid paths answer 404', async ({ page, browser }) => {
  test.setTimeout(420_000)
  await signIn(page)
  const texts = demoTexts('sf-collection')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await freeStoredPhotos(1), price: '510,00' })
  await publish(page, id, texts.nameFr)
  const from = (await db.main(id)).collection_id
  const target = (await db.publishedCollections()).find((collection) => collection.id !== from)!
  const key = await collectionKey(target.id)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    // Move the published product to another published collection, from that collection's page (the Manager's operation).
    await page.goto(`/manager/collections/${target.id}`)
    await page.getByRole('button', { name: 'Ajouter des bijoux' }).click()
    const dialog = page.getByRole('dialog', { name: `Ajouter à ${target.name}` })
    await dialog.getByLabel('Rechercher').fill(texts.nameFr)
    await dialog.getByRole('checkbox', { name: new RegExp(texts.nameFr) }).check()
    await dialog.getByRole('button', { name: 'Déplacer ce bijou ici' }).click()
    await announced(page, `1 bijou déplacé vers ${target.name}.`)
    await expect.poll(async () => (await db.main(id)).collection_id, { message: 'the published row moved' }).toBe(target.id)
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'still public after the move').toBe(200)
    await expect(shop.locator('h1')).toHaveText(texts.nameFr)
    // The piece page names its public collection, a link to that collection's page.
    await expect(collectionLink(shop), 'the piece page links to its new collection').toHaveAttribute('href', `/fr/collections/${key}`)
    await expect(collectionLink(shop)).toHaveText(target.name)
    // Rename that published collection (« Enregistrer » saves a live collection): the piece page follows the new name.
    const renamed = `${target.name} ${lane.run}`
    await page.goto(`/manager/collections/${target.id}`)
    await page.getByRole('button', { name: 'Modifier', exact: true }).click()
    await page.getByRole('dialog').locator('#collection-name-fr').fill(renamed)
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer', exact: true }).click()
    await expect(page.getByRole('status').getByText(`Collection « ${renamed} » enregistrée.`)).toBeVisible()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'still public after the rename').toBe(200)
    await expect(collectionLink(shop), 'the piece page shows the saved name').toHaveText(renamed)
    await expect(collectionLink(shop), 'at the same address (the key is never renamed)').toHaveAttribute('href', `/fr/collections/${key}`)
    expect((await shop.goto(shopUrl(`/fr/collections/${key}`)))?.status()).toBe(200)
    await expect(shop.locator('h1')).toHaveText(renamed)
    await expect(catalogueCard(shop, texts.slug), 'the collection page lists the piece').toHaveCount(1)
    // Restore the collection's name for the specs after this one.
    await page.goto(`/manager/collections/${target.id}`)
    await page.getByRole('button', { name: 'Modifier', exact: true }).click()
    await page.getByRole('dialog').locator('#collection-name-fr').fill(target.name)
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer', exact: true }).click()
    await expect(page.getByRole('status').getByText(`Collection « ${target.name} » enregistrée.`)).toBeVisible()

    // Invalid paths: an unknown scene, an unknown product, a product under another scene, an unknown or English locale,
    // an unknown collection.
    for (const route of ['/fr/vitrine/not-a-scene', '/fr/vitrine/new-arrivals/bijou/demo-not-a-product', `/fr/vitrine/rings/bijou/${texts.slug}`, `/xx/vitrine/new-arrivals/bijou/${texts.slug}`, `/en/vitrine/new-arrivals/bijou/${texts.slug}`, '/en', '/fr/collections/not-a-collection']) {
      expect((await shop.goto(shopUrl(route)))?.status(), route).toBe(404)
    }
    await hide(page, id, texts.nameFr)
  } finally { await visitor.close() }
})

test('the public store settings follow the Manager\'s saved settings, in French and Arabic', async ({ page, browser }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const [saved] = await db.rows<{ name_fr: string; name_ar: string | null }>('SELECT name_fr, name_ar FROM public.store_settings WHERE id = 1')
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  const save = async (fr: string, ar: string) => {
    await page.goto('/manager/settings')
    await expect(page.getByRole('heading', { level: 1, name: 'Paramètres' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.getByLabel('Nom de la boutique', { exact: false }).first().fill(fr)
    await page.getByLabel('Nom de la boutique', { exact: false }).last().fill(ar)
    await page.getByRole('button', { name: 'Enregistrer' }).click()
    await announced(page, 'Paramètres enregistrés')
  }
  try {
    const shop = await visitor.newPage()
    const fr = `Maison fictive ${lane.run.slice(-6)}`
    const ar = 'دار خيالية'
    await save(fr, ar)
    await shop.goto(shopUrl('/fr'))
    await expect(shop, 'the French title carries the saved name').toHaveTitle(new RegExp(fr))
    await expect(shop.locator('a.cat-wordmark'), 'the French wordmark carries the saved name').toHaveText(fr)
    await shop.goto(shopUrl('/ar'))
    await expect(shop, 'the Arabic title carries the saved Arabic name').toHaveTitle(new RegExp(ar))
    await expect(shop.locator('a.cat-wordmark'), 'the Arabic wordmark carries the saved Arabic name').toHaveText(ar)
  } finally {
    await save(saved.name_fr, saved.name_ar ?? '').catch(() => undefined)
    await visitor.close()
  }
})

test('the storefront cannot act as the Manager, even with the owner\'s session cookie: no Manager page or API, no private photo', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('sf-isolation')
  const id = await createDraft(page, texts)
  const [photo] = await freeStoredPhotos(1)
  await completeDraft(page, id, { photos: [photo], price: '330,00' })
  // The session cookie is per host, not per port: this page's storefront requests carry it.
  expect((await page.context().cookies(lane.storefrontOrigin)).some((cookie) => cookie.name === 'payload-token'), 'the owner\'s cookie also goes to the storefront').toBe(true)
  await page.goto(shopUrl('/fr'))
  const checks: [string, string, { method?: string; body?: string }?][] = [
    ['the Manager', '/manager'], ['its sign-in page', '/manager/login'], ['a product page of the Manager', `/manager/${id}`],
    ['the former store preview', '/fr/preview/store'], ['a former product preview', `/fr/preview/store/product/${id}`],
    ['the draft photo\'s preview', `/jewelry-media/${photo.id}?preview=1`], ['the draft photo', `/jewelry-media/${photo.id}`],
    ['the product list API', '/manager/api/products'], ['the session API', '/manager/api/auth/session'],
    ['a sign-in', '/manager/api/auth/login', { method: 'POST', body: '{}' }], ['a product save', `/manager/api/products/${id}`, { method: 'PUT', body: '{}' }],
    ['a publication', `/manager/api/products/${id}/publish`, { method: 'POST', body: '{}' }], ['a settings save', '/manager/api/store-settings', { method: 'POST', body: '{}' }],
    ['a price activation', `/manager/api/products/${id}/calculated-price-draft/activation`, { method: 'POST', body: '{}' }],
    ['a gold quote', '/manager/api/gold-quotes', { method: 'POST', body: '{}' }], ['a sign-out of other sessions', '/manager/api/auth/sign-out-others', { method: 'POST', body: '{}' }],
    ['the retired admin', '/admin'], ['the retired API', '/api/users'],
  ]
  for (const [what, route, init] of checks) {
    const answer = await fetchStatus(page, shopUrl(route), init)
    expect(answer.status, `${what} (${route})`).toBe(404)
    expect(answer.text.includes(texts.nameFr), `${what} carries no draft content`).toBe(false)
  }
  expect((await db.main(id)).status, 'nothing was published').toBe('draft')
  // The owner's private store preview was removed with the immersive storefront: the Manager does not serve it either.
  expect((await page.goto(`${lane.managerOrigin}/fr/preview/store`))?.status(), 'no private preview on the Manager').toBe(404)
  const draftPreview = await fetchStatus(page, `${lane.managerOrigin}/fr/vitrine/new-arrivals/bijou/${texts.slug}`)
  expect(draftPreview.status, 'the Manager\'s own catalogue does not show the draft').toBe(404)
  expect(draftPreview.text.includes(texts.nameFr)).toBe(false)
})

test('the catalogue at five widths: public pages without overflow, French and Arabic directions, no automated accessibility violation at any width', async ({ page, browser }) => {
  test.setTimeout(900_000)
  await signIn(page)
  const texts = demoTexts('sf-a11y')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await freeStoredPhotos(1), price: '1 875,00' })
  await publish(page, id, texts.nameFr)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    const collection = await collectionLink(shop).getAttribute('href').catch(() => null)
    for (const locale of ['fr', 'ar'] as const) {
      const routes = [`/${locale}`, `/${locale}/collections`, ...(collection ? [collection.replace(/^\/fr\//, `/${locale}/`)] : []), `/${locale}/vitrine/new-arrivals/bijou/${texts.slug}`]
      for (const route of routes) {
        for (const width of WIDTHS) {
          await shop.setViewportSize({ width, height: 900 })
          expect((await shop.goto(shopUrl(route)))?.status(), `${route} at ${width}`).toBe(200)
          await expect(shop.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
          await expect(shop.locator('html')).toHaveAttribute('lang', locale)
          // The elements that reach past the viewport, named in the failure (empty when the page fits).
          const overflowing = await shop.evaluate(() => {
            if (document.documentElement.scrollWidth <= window.innerWidth) return []
            const over = [...document.querySelectorAll('body *')].filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && (box.right > window.innerWidth + 1 || box.left < -1) })
            // The innermost ones, and the widest element of the page, with their sizes.
            const leaves = over.filter((element) => !over.some((other) => other !== element && element.contains(other)))
            const describe = (element: Element) => `${element.tagName.toLowerCase()}.${String(element.getAttribute('class') ?? '').split(' ').slice(0, 4).join('.')} [${Math.round(element.getBoundingClientRect().left)}…${Math.round(element.getBoundingClientRect().right)}] « ${(element.textContent ?? '').trim().slice(0, 60)} »`
            // Text wider than its own box (a long word that does not wrap): the box fits, its text does not.
            const spilling = [...document.querySelectorAll('body *')].filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0 && getComputedStyle(element).overflowX === 'visible')
            const spill = (element: Element) => `text wider than its box: ${describe(element)} (${element.scrollWidth} > ${element.clientWidth})`
            return [`scrollWidth ${document.documentElement.scrollWidth} / ${window.innerWidth}`, ...leaves.slice(0, 12).map(describe), ...over.slice(0, 4).map((element) => `outer: ${describe(element)}`), ...spilling.filter((element) => !spilling.some((other) => other !== element && element.contains(other))).slice(0, 6).map(spill)]
          })
          // Soft: every route and width is still checked (and scanned) after a failure; the test fails on any of them.
          expect.soft(overflowing, `${route} at ${width}: no horizontal overflow`).toEqual([])
          await shop.waitForLoadState('networkidle')
          const { violations } = await new AxeBuilder({ page: shop }).withTags(WCAG).analyze()
          expect.soft(violations.map((violation) => `${violation.id}: ${violation.nodes.length}`), `${route} at ${width}: automated WCAG A/AA checks`).toEqual([])
        }
      }
    }
    // The keyboard reaches the piece's card from the catalogue, with a visible focus.
    await shop.setViewportSize({ width: 1440, height: 900 })
    await shop.goto(shopUrl('/fr'))
    const product = catalogueCard(shop, texts.slug).first()
    await expect(product).toBeVisible()
    for (let presses = 0; presses < 400 && !(await product.evaluate((element) => element === document.activeElement)); presses++) await shop.keyboard.press('Tab')
    await expect(product).toBeFocused()
    expect(await product.evaluate((element) => getComputedStyle(element).outlineStyle !== 'none' || getComputedStyle(element).boxShadow !== 'none'), 'a visible focus indicator').toBe(true)
  } finally {
    await visitor.close()
    await hide(page, id, texts.nameFr)
  }
})

test('a database interruption: the storefront answers its error without details or fallback, then recovers on its own', async ({ page, browser }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('sf-outage')
  const id = await createDraft(page, texts)
  const [photo] = await freeStoredPhotos(1)
  await completeDraft(page, id, { photos: [photo], price: '777,00' })
  await publish(page, id, texts.nameFr)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    container('pause')
    try {
      // Past the pool's idle window (10 s), so each request needs a new connection, which times out (5 s).
      await shop.waitForTimeout(12_000)
      for (const route of ['/fr', '/fr/collections', `/fr/vitrine/new-arrivals/bijou/${texts.slug}`]) {
        const answer = await shop.request.get(shopUrl(route), { timeout: 90_000 })
        expect(answer.status(), `${route} during the interruption`).toBe(500)
        const body = await answer.text()
        expect(/ECONNREFUSED|connection timeout|Connection terminated|postgres(?:ql)?:\/\/|djs_v3_|password authentication|\bpg_[a-z]/i.test(body), `${route}: no database detail in the answer`).toBe(false)
        expect(body.includes(texts.nameFr), `${route}: no product content served from elsewhere`).toBe(false)
      }
      const media = await shop.request.get(shopUrl(`/jewelry-media/${photo.id}`), { timeout: 90_000 })
      expect(media.status(), 'the photo route answers its private failure').toBe(503)
      expect((await media.body()).byteLength).toBe(0)
    } finally { container('unpause') }
    await expect(async () => {
      const answer = await shop.request.get(storefrontProduct(texts.slug), { timeout: 30_000 })
      expect(answer.status()).toBe(200)
    }, 'the storefront recovers once the database answers again').toPass({ timeout: 90_000 })
    await shop.goto(storefrontProduct(texts.slug))
    await expect(shop.locator('h1')).toHaveText(texts.nameFr)
  } finally {
    await visitor.close()
    await hide(page, id, texts.nameFr)
  }
})
