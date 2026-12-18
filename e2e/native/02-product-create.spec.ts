import { expect, test } from '@playwright/test'

import { addLibraryPhotos, annotateTopology, chooseCollectionAndScene, createDraft, Db, demoTexts, describePhoto, fillTexts, FRENCH, lane, next, NO_STOREFRONT, openNewProduct, signIn, storefrontProduct } from './support'

// Creating a product: a private bilingual draft, created by the database's creation function
// (djs_create_bilingual_draft), whose receipt proves the native path. /manager/new is the four-step editor; its first
// save creates the draft from its texts, then saves the rest of the form to it (the draft save). French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('creates a private bilingual draft through the creation function', async ({ page }) => {
  const texts = demoTexts('create')
  await signIn(page)
  const id = await createDraft(page, texts)

  const latest = await db.latest(id)
  expect(latest, 'the draft has its first version').toBeTruthy()
  expect(latest).toMatchObject({ status: 'draft', slug: texts.slug, nameFr: texts.nameFr, nameAr: texts.nameAr, descriptionFr: texts.descriptionFr })
  expect((await db.main(id)).status).toBe('draft')
  expect(await db.creationReceipts(id), 'the creation function recorded its receipt').toBe(1)

  // The review page opened on the new draft, and the product list shows it, private.
  await expect(page.getByRole('heading', { level: 1, name: texts.nameFr })).toBeVisible()
  await page.goto('/manager')
  await expect(page.getByRole('row', { name: new RegExp(texts.nameFr) })).toBeVisible()
  if (lane.storefront) expect((await fetch(storefrontProduct(texts.slug))).status, 'a draft is not on the storefront').toBe(404)
  else test.info().annotations.push({ type: 'not run', description: NO_STOREFRONT })
})

test('creates a complete draft in four steps: photo, texts, collection and scene, price, one save', async ({ page }) => {
  const texts = demoTexts('create-four-steps')
  const [photo] = await db.freePhotos(1)
  await signIn(page)
  await openNewProduct(page)
  await addLibraryPhotos(page, [photo])
  await describePhoto(page, 0, 'Photo fictive 1', 'صورة خيالية 1')
  await next(page)
  await fillTexts(page, texts)
  await chooseCollectionAndScene(page)
  await next(page)
  await page.locator('input[name=price]').fill('1 250,00')
  await next(page)
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
  await expect(page, 'one save opens the review page of the new draft').toHaveURL(/\/manager\/\d+$/)
  const id = Number(new URL(page.url()).pathname.split('/')[2])

  const latest = await db.latest(id)
  expect(latest).toMatchObject({ status: 'draft', slug: texts.slug, nameFr: texts.nameFr, nameAr: texts.nameAr, price_minor: '125000', pricing_method: 'fixed' })
  expect(latest?.collection_id, 'the collection chosen before the product existed').toBeTruthy()
  expect(latest?.scene_id, 'the scene chosen before the product existed').toBeTruthy()
  expect(latest?.photos, 'the photo and its descriptions').toEqual([{ media: photo.id, alt_fr: 'Photo fictive 1', alt_ar: 'صورة خيالية 1' }])
  expect(await db.creationReceipts(id), 'created once, by the creation function').toBe(1)
  expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_products WHERE slug = $1', [texts.slug]))[0].n, 'one product').toBe(1)
  await expect(page.getByRole('heading', { level: 1, name: texts.nameFr })).toBeVisible()
})

test('refuses a first save without any text: nothing is created', async ({ page }) => {
  await signIn(page)
  await openNewProduct(page)
  const [photo] = await db.freePhotos(1)
  await addLibraryPhotos(page, [photo])
  const before = (await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_products'))[0].n
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
  await expect(page.getByText('Saisissez au moins un nom ou une description avant le premier enregistrement', { exact: false }).first()).toBeVisible()
  await expect(page).toHaveURL(/\/manager\/new$/)
  expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_products'))[0].n, 'nothing was created').toBe(before)
})
