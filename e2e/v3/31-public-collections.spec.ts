import { existsSync } from 'node:fs'
import path from 'node:path'

import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, anonymousContext, completeDraft, createDraft, Db, demoTexts, FRENCH, lane, publish, signIn } from '../native/support'
import { messages } from '../../src/i18n/messages'

// The public collections, through the integrated V3 lane (--lane-storefront), in a real browser:
// - the catalogue: « Collections » in the header beside « Catalogue », /fr|ar/collections and /fr|ar/collections/<key>
//   with their links, by keyboard; English, an unknown key and a published collection the shop shows no piece of answer
//   404; a rename shows at once under the same address (the key never changes);
// - French and Arabic (right to left), light and dark (the visitor's system setting, in CSS alone), at
//   320/390/768/1024/1440 px and the header's widest labels at 1280 and 1366 px: direction, palette, no horizontal
//   overflow, the store's name whole, axe (WCAG 2.0/2.1 A and AA: automated checks only, which do not establish WCAG
//   conformance). Screenshots go to test-results/, never committed.
//
// The homepage builder (its « Collection à la une » section and its showcase source) was removed: those checks are not
// carried over.

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const WIDTHS = [320, 390, 768, 1024, 1440] as const
const NO_INTEGRATED = 'needs --lane-storefront: the collection pages are the storefront\'s'
/** The catalogue's page background, light and dark (src/app/[locale]/catalogue.css). */
const BACKGROUND = { light: '#f3efe8', dark: '#15110d' } as const

type Target = { id: number; key: string; nameFr: string; nameAr: string }

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })
test.skip(!lane.storefront, NO_INTEGRATED)

const shopUrl = (pathname: string) => `${lane.storefrontOrigin}${pathname}`
// Soft checks: every page, palette and width is still checked after a failure; the test fails on any of them.
const noOverflow = async (page: Page, label: string) => {
  const { scroll, client, spilling } = await page.evaluate(() => {
    // Text wider than its own box (a long word that does not wrap), named in the failure.
    const spills = [...document.querySelectorAll('body *')].filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0 && getComputedStyle(element).overflowX === 'visible')
    const innermost = spills.filter((element) => !spills.some((other) => other !== element && element.contains(other)))
    return { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, spilling: innermost.slice(0, 4).map((element) => `${element.tagName.toLowerCase()}.${element.className} ${element.scrollWidth} > ${element.clientWidth} « ${(element.textContent ?? '').trim().slice(0, 60)} »`) }
  })
  expect.soft(scroll, `${label}: horizontal overflow${spilling.length ? ` (text wider than its box: ${spilling.join(' | ')})` : ''}`).toBeLessThanOrEqual(client + 1)
}
const axe = async (page: Page, label: string) => {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect.soft(violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`), `axe · ${label}`).toEqual([])
}

/** The published collection (both names) holding the most published pieces, and its names. */
async function largestCollection(): Promise<Target & { pieces: number }> {
  const [row] = await db.rows<Target & { pieces: number }>(`SELECT c.id, c.stable_id AS key, fr.name AS "nameFr", ar.name AS "nameAr", count(p.id)::int AS pieces
    FROM public.jewelry_collections c
    JOIN public.jewelry_collections_locales fr ON fr._parent_id = c.id AND fr._locale = 'fr'
    JOIN public.jewelry_collections_locales ar ON ar._parent_id = c.id AND ar._locale = 'ar'
    LEFT JOIN public.jewelry_products p ON p.collection_id = c.id AND p._status = 'published'
    WHERE c._status = 'published' GROUP BY c.id, c.stable_id, fr.name, ar.name ORDER BY count(p.id) DESC, c.id LIMIT 1`)
  return row
}

/** At least `wanted` published pieces in one published collection (new pieces join the form's first collection). */
async function collectionWithPieces(page: Page, wanted: number): Promise<Target> {
  for (let index = 0; (await largestCollection()).pieces < wanted; index++) {
    const texts = demoTexts(`collections-${index}`)
    const id = await createDraft(page, texts)
    const [photo] = (await db.freePhotos(4)).filter((each) => existsSync(path.join(lane.mediaDirectory, each.filename)))
    await completeDraft(page, id, { photos: [photo], price: `${710 + index * 10},00` })
    await publish(page, id, texts.nameFr)
  }
  const { pieces, ...target } = await largestCollection()
  void pieces
  return target
}

async function rename(page: Page, target: Target, name: string): Promise<void> {
  await page.goto(`/manager/collections/${target.id}`)
  await page.getByRole('button', { name: 'Modifier', exact: true }).click()
  await page.getByRole('dialog').locator('#collection-name-fr').fill(name)
  await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer', exact: true }).click()
  // `next dev` compiles the save route on its first call: run alone, this spec makes that call.
  await expect(page.getByRole('status').getByText(`Collection « ${name} » enregistrée.`)).toBeVisible({ timeout: 90_000 })
}

let target: Target | undefined

test('the catalogue: « Collections » in the header, the two pages by keyboard, 404s, a rename at once', async ({ page, browser }) => {
  test.setTimeout(900_000)
  await signIn(page)
  target = await collectionWithPieces(page, 4)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    // The header entry beside « Catalogue »; on the catalogue, not the current page.
    for (const width of [1440, 390] as const) {
      await shop.setViewportSize({ width, height: 900 })
      expect((await shop.goto(shopUrl('/fr')))?.status()).toBe(200)
      const navigation = shop.getByRole('navigation', { name: messages.fr.mainNavigation })
      await expect(navigation.getByRole('link', { name: 'Catalogue', exact: true }), `${width}: the catalogue is the current page`).toHaveAttribute('aria-current', 'page')
      const entry = navigation.getByRole('link', { name: 'Collections', exact: true })
      await expect(entry, `${width}: the entry shows`).toBeVisible()
      await expect(entry).not.toHaveAttribute('aria-current', 'page')
      await entry.click()
      await expect(shop).toHaveURL(shopUrl('/fr/collections'))
      await expect(shop.getByRole('heading', { level: 1, name: 'Collections' })).toBeVisible()
      await expect(shop.getByRole('navigation', { name: messages.fr.mainNavigation }).getByRole('link', { name: 'Collections', exact: true })).toHaveAttribute('aria-current', 'page')
    }
    // Demonstration collection pages are never indexed (noindex, no sitemap entry).
    await expect(shop.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)

    // By keyboard: Tab reaches the collection's link, Enter opens its page.
    await shop.setViewportSize({ width: 1440, height: 900 })
    await shop.goto(shopUrl('/fr/collections'))
    const link = shop.getByRole('link', { name: new RegExp(target.nameFr) })
    await expect(link).toBeVisible()
    let reached = false
    for (let step = 0; step < 60 && !reached; step++) {
      await shop.keyboard.press('Tab')
      reached = await link.evaluate((element) => element === document.activeElement)
    }
    expect(reached, 'Tab reaches the collection').toBe(true)
    await shop.keyboard.press('Enter')
    await expect(shop).toHaveURL(shopUrl(`/fr/collections/${target.key}`))
    await expect(shop.getByRole('heading', { level: 1, name: target.nameFr })).toBeVisible()
    const pieces = shop.locator('main a[href*="/bijou/"]')
    expect(await pieces.count(), 'its published pieces').toBeGreaterThanOrEqual(4)
    const back = shop.locator('main .cat-back a')
    await expect(back, 'the way back to every collection').toHaveAttribute('href', '/fr/collections')
    await expect(back).toHaveText('Collections')
    const first = await pieces.first().getAttribute('href')
    expect((await shop.goto(shopUrl(first!)))?.status(), 'a piece of the collection opens').toBe(200)

    // Arabic, right to left.
    expect((await shop.goto(shopUrl('/ar/collections')))?.status()).toBe(200)
    await expect(shop.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(shop.getByRole('heading', { level: 1, name: 'المجموعات' })).toBeVisible()
    await shop.getByRole('link', { name: new RegExp(target.nameAr) }).click()
    await expect(shop).toHaveURL(shopUrl(`/ar/collections/${target.key}`))
    await expect(shop.getByRole('heading', { level: 1, name: target.nameAr })).toBeVisible()

    // 404: English (no content, no French fallback), an unknown key, a published collection the shop shows no piece of.
    const empty = await db.rows<{ key: string }>(`SELECT c.stable_id AS key FROM public.jewelry_collections c WHERE c._status = 'published' AND c.stable_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p.collection_id = c.id AND p._status = 'published') ORDER BY c.id LIMIT 1`)
    for (const pathname of ['/en/collections', `/en/collections/${target.key}`, '/fr/collections/not-a-collection', '/ar/collections/Not-A-Key', ...empty.map((row) => `/fr/collections/${row.key}`)]) {
      expect((await shop.goto(shopUrl(pathname)))?.status(), pathname).toBe(404)
    }

    // A rename shows at the next request, under the same address; the name is put back for the tests after this one.
    const renamed = `${target.nameFr} ${lane.run}`
    await rename(page, target, renamed)
    try {
      expect((await shop.goto(shopUrl(`/fr/collections/${target.key}`)))?.status()).toBe(200)
      await expect(shop.getByRole('heading', { level: 1, name: renamed })).toBeVisible()
      expect((await shop.goto(shopUrl('/fr/collections')))?.status()).toBe(200)
      await expect(shop.getByRole('link', { name: new RegExp(renamed) }), 'the collections page lists the new name').toHaveAttribute('href', `/fr/collections/${target.key}`)
    } finally {
      await rename(page, target, target.nameFr)
    }
  } finally { await visitor.close() }
})

test('French and Arabic, light and dark, at five widths and the header\'s widest: the collection pages and the catalogue', async ({ page, browser }) => {
  test.setTimeout(1_800_000)
  await signIn(page)
  target ??= await collectionWithPieces(page, 4)
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    for (const language of ['fr', 'ar'] as const) {
      for (const colorScheme of ['light', 'dark'] as const) {
        // The visitor's system setting: the catalogue's palette follows it in CSS alone (no script, no stored choice).
        await shop.emulateMedia({ colorScheme })
        for (const [file, pathname] of [['collections', `/${language}/collections`], ['collection', `/${language}/collections/${target.key}`], ['home', `/${language}`]] as const) {
          // Also 1280 and 1366 px, where the header's labels take the most room.
          for (const width of [...WIDTHS, 1280, 1366]) {
            const label = `${pathname} ${colorScheme} at ${width}px`
            await shop.setViewportSize({ width, height: 900 })
            expect((await shop.goto(shopUrl(pathname)))?.status(), label).toBe(200)
            await shop.waitForLoadState('networkidle')
            await expect(shop.locator('html'), label).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
            await expect(shop.locator('html'), label).toHaveAttribute('lang', language)
            expect(await shop.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cat-bg').trim()), `${label}: the ${colorScheme} palette`).toBe(BACKGROUND[colorScheme])
            await shop.evaluate(async () => { await document.fonts.ready })
            await noOverflow(shop, label)
            // The « Collections » entry never takes the store's name's room (the default name fits).
            expect(await shop.locator('header a.cat-wordmark').first().evaluate((element) => element.scrollWidth <= element.clientWidth), `${label}: the store's name is not cut`).toBe(true)
            await expect(shop.getByRole('navigation', { name: messages[language].mainNavigation }).getByRole('link', { name: messages[language].collections, exact: true }), label).toBeVisible()
            await shop.screenshot({ path: test.info().outputPath(`storefront-${language}-${colorScheme}-${file}-${width}.png`), fullPage: true })
            await axe(shop, label)
          }
        }
      }
    }
  } finally { await visitor.close() }
})
