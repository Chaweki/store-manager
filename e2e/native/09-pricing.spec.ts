import { expect, test } from '@playwright/test'

import { anonymousContext, annotateTopology, completeDraft, createDraft, Db, demoTexts, FRENCH, frenchMoney, lane, NO_STOREFRONT, piecePrice, publish, signIn, storefrontProduct } from './support'

// Currency and pricing: the Manager shows the store's currency; a fixed price typed in French is stored in minor units
// of that currency and printed back the same way in the Manager and in the public catalogue. (The calculated price, from
// approval to publication, is e2e/v3/20-calculated-pricing.spec.ts.) French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('shows the store currency and stores and prints a fixed price in its minor units', async ({ page, browser }) => {
  const currency = await db.storeCurrency()
  expect(currency, 'the lane created the store in the currency it was asked for').toBe(lane.currency)
  await signIn(page)
  await page.goto('/manager/currency')
  await expect(page.getByRole('heading', { level: 1, name: 'Devise de la boutique' })).toBeVisible()
  await expect(page.locator('#store-currency')).toHaveValue(currency)
  await expect(page.getByText('Exemple fictif en français :')).toContainText(frenchMoney('2 900', null, currency))

  const texts = demoTexts('price')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 234,50' })
  const latest = await db.latest(id)
  expect(latest, 'the price is stored in minor units of the store currency').toMatchObject({ price_minor: '123450', currency, pricing_method: 'fixed' })
  await page.goto(`/manager/${id}`)
  await expect(page.getByRole('main')).toContainText(frenchMoney('1 234', '50', currency))

  await publish(page, id, texts.nameFr)
  expect(await db.main(id)).toMatchObject({ status: 'published', price_minor: '123450', currency })
  if (!lane.storefront) { test.info().annotations.push({ type: 'not run', description: NO_STOREFRONT }); return }
  const visitor = await anonymousContext(browser, lane.storefrontOrigin)
  try {
    const shop = await visitor.newPage()
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    await expect(piecePrice(shop)).toHaveCount(1)
    await expect(piecePrice(shop)).toHaveText(frenchMoney('1 234', '50', currency))
  } finally { await visitor.close() }
})
