import { expect, test } from '@playwright/test'

import { annotateTopology, completeDraft, createDraft, Db, demoTexts, FRENCH, hide, publish, signIn } from './support'

// Publishing a complete draft and hiding it again, from the product page. Each step is a native lifecycle operation
// with its own receipt (`publish`, `hide`). French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('publishes a complete draft and hides it again, as native operations', async ({ page }) => {
  const since = new Date()
  const texts = demoTexts('publish')
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '980,00' })

  await publish(page, id, texts.nameFr)
  expect((await db.main(id)).status, 'the main row is on sale').toBe('published')
  expect(await db.receipts(id, 'publish', since), 'the publication is a native operation').toBe(1)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Masquer', exact: true }), 'a published product can be hidden').toBeVisible()

  await hide(page, id, texts.nameFr)
  expect((await db.main(id)).status, 'the main row is back to draft').toBe('draft')
  expect(await db.receipts(id, 'hide', since), 'hiding is a native operation').toBe(1)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Publier…', exact: true }), 'a hidden product can be published again').toBeVisible()
})
