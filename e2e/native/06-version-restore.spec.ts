import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, completeDraft, createDraft, Db, demoTexts, FRENCH, frenchMoney, lane, next, openEditor, restoreById, saveEditor, signIn } from './support'

// Restoring a product version as a draft, from its history (a native `restore` with its receipt). A restore that
// changes the photos is supported natively too: 12-restore-photos-and-move.spec.ts covers it. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

async function openHistory(page: Page, id: number) {
  await page.goto(`/manager/${id}/history`)
  await expect(page.getByRole('heading', { level: 1, name: /^Historique · / })).toBeVisible()
  return page.locator('.v2-history__item')
}

test('restores an earlier version with the same photos as the draft, as a native restore', async ({ page }) => {
  const since = new Date()
  const texts = demoTexts('restore')
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 200,00' })
  // A later draft: another French name and price, the same photo.
  await openEditor(page, id)
  await next(page)
  await page.locator('input[name=nameFr]').fill(`${texts.nameFr} variante`)
  await next(page)
  await page.locator('input[name=price]').fill('1 450,00')
  await next(page)
  await saveEditor(page, id)
  expect(await db.latest(id)).toMatchObject({ nameFr: `${texts.nameFr} variante`, price_minor: '145000' })

  // A step change saves too, so the version to restore is named by its content: the newest one with the first French
  // name and the price 1 200,00 (the completed draft), by its id.
  const earlier = await db.versionWith(id, { nameFr: texts.nameFr, priceMinor: '120000' })
  expect(earlier, 'the history holds the completed draft priced 1 200,00').toBeDefined()
  const items = await openHistory(page, id)
  await expect(items.filter({ hasText: frenchMoney('1 200', '00', lane.currency) }).first(), 'the history lists a version priced 1 200,00').toBeVisible()
  await restoreById(page, id, earlier!)
  await expect(page.getByRole('status').filter({ hasText: 'Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.' })).toBeVisible()

  expect(await db.latest(id), 'the draft is the earlier version again').toMatchObject({ nameFr: texts.nameFr, price_minor: '120000', status: 'draft' })
  expect(await db.receipts(id, 'restore', since), 'the restore is a native operation').toBe(1)
  await openEditor(page, id)
  await next(page)
  await expect(page.locator('input[name=nameFr]')).toHaveValue(texts.nameFr)
})
