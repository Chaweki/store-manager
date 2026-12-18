import { expect, test } from '@playwright/test'

import { addLibraryPhotos, annotateTopology, completeDraft, createDraft, Db, demoTexts, describePhoto, FRENCH, next, openEditor, photoNames, publish, restoreById, saveEditor, selectPhoto, signIn } from './support'

// Two native writes that an earlier version refused as "not available yet": a restore that brings back a photo, and
// moving a published product to another collection. Both are native operations with their receipts (`restore`,
// `collection-move`). French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('restores a version that brings back a photo, as a native restore', async ({ page }) => {
  const since = new Date()
  const texts = demoTexts('restore-photo-back')
  const [first, second] = await db.freePhotos(2)
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: [first], price: '1 200,00' })

  // A later draft replaces the photo and the price.
  await openEditor(page, id)
  await addLibraryPhotos(page, [second])
  await describePhoto(page, 1, 'Autre vue fictive', 'منظر آخر')
  await selectPhoto(page, 0)
  await page.getByRole('button', { name: 'Retirer', exact: true }).click()
  await expect(photoNames(page)).toHaveText([new RegExp(`^${second.filename}`)])
  await next(page)
  await next(page)
  await page.locator('input[name=price]').fill('1 300,00')
  await next(page)
  await saveEditor(page, id)
  expect((await db.latest(id))?.photos.map((photo) => photo.media)).toEqual([second.id])

  // A step change saves too: the version to restore is the newest one with the first photo and the price
  // 1 200,00 (the completed draft), named by its id.
  const earlier = await db.versionWith(id, { priceMinor: '120000', photos: [first.id] })
  expect(earlier, 'the history holds the completed draft with its first photo').toBeDefined()
  await restoreById(page, id, earlier!)
  await expect(page.getByRole('status').filter({ hasText: 'Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.' })).toBeVisible()
  const latest = await db.latest(id)
  expect(latest?.photos.map((photo) => photo.media), 'the earlier photo is back').toEqual([first.id])
  expect(latest, 'with the earlier price, as a draft').toMatchObject({ price_minor: '120000', status: 'draft' })
  expect(await db.mediaOwner(first.id), 'the product still owns the photo it brought back').toBe(id)
  expect(await db.receipts(id, 'restore', since), 'the restore is a native operation').toBe(1)
})

test('moves a published product to another collection, as a native move', async ({ page }) => {
  const since = new Date()
  const texts = demoTexts('move-published')
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '880,00' })
  await publish(page, id, texts.nameFr)
  const from = (await db.main(id)).collection_id
  const target = (await db.publishedCollections()).find((collection) => collection.id !== from)
  expect(target, 'a second published collection exists (the seed has several)').toBeTruthy()

  await page.goto(`/manager/collections/${target!.id}`)
  await expect(page.getByRole('heading', { level: 1, name: target!.name })).toBeVisible()
  await page.getByRole('button', { name: 'Ajouter des bijoux' }).click()
  const sheet = page.getByRole('dialog', { name: `Ajouter à ${target!.name}` })
  await sheet.getByRole('checkbox', { name: new RegExp(texts.nameFr) }).check()
  await sheet.getByRole('button', { name: 'Déplacer ce bijou ici' }).click()
  await expect(page.getByRole('status').getByText(`1 bijou déplacé vers ${target!.name}.`)).toBeVisible()

  expect(await db.main(id), 'the published product is in the new collection, still on sale').toMatchObject({ status: 'published', collection_id: target!.id })
  expect(await db.receipts(id, 'collection-move', since), 'the move is a native operation').toBeGreaterThanOrEqual(1)
})
