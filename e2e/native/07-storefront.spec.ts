import { expect, test } from '@playwright/test'

import { anonymousContext, annotateTopology, catalogueCard, completeDraft, createDraft, Db, demoTexts, FRENCH, hide, lane, NO_STOREFRONT, publish, signIn, storefrontProduct } from './support'

// Public catalogue reads, on the read-only storefront identity (its own process and database login): a published
// product has its page and its card in the catalogue; a draft, and a product hidden again, have neither. The Manager
// runs in French.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })
test.skip(!lane.storefront, NO_STOREFRONT)

test('a published product is in the catalogue; a draft and a hidden product are not', async ({ page, browser }) => {
  const texts = demoTexts('storefront')
  const draftOnly = demoTexts('storefront-draft')
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '2 345,60' })
  await createDraft(page, draftOnly)

  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'a complete draft is not public').toBe(404)
    expect((await shop.goto(storefrontProduct(draftOnly.slug)))?.status(), 'a draft is not public').toBe(404)

    await publish(page, id, texts.nameFr)
    const response = await shop.goto(storefrontProduct(texts.slug))
    expect(response?.status(), 'the published product has its catalogue page').toBe(200)
    await expect(shop.locator('h1')).toHaveText(texts.nameFr)
    // The catalogue home lists every published piece by display window (the scene list pages were removed with the
    // immersive storefront): the published piece has its card there, the draft has none.
    expect((await shop.goto(`${lane.storefrontOrigin}/fr`))?.status()).toBe(200)
    await expect(catalogueCard(shop, texts.slug).first(), 'the catalogue lists the published product').toBeAttached()
    await expect(catalogueCard(shop, texts.slug).locator('.cat-card__name')).toHaveText(texts.nameFr)
    await expect(catalogueCard(shop, draftOnly.slug), 'the catalogue does not list the draft').toHaveCount(0)
    const arabic = await shop.goto(storefrontProduct(texts.slug, 'ar'))
    expect(arabic?.status()).toBe(200)
    await expect(shop.locator('h1')).toHaveText(texts.nameAr)
    expect((await shop.goto(storefrontProduct(draftOnly.slug)))?.status(), 'the draft stays private').toBe(404)

    await hide(page, id, texts.nameFr)
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'a hidden product leaves the catalogue').toBe(404)
    await shop.goto(`${lane.storefrontOrigin}/fr`)
    await expect(catalogueCard(shop, texts.slug), 'a hidden product has no card any more').toHaveCount(0)
  } finally { await visitor.close() }
})
