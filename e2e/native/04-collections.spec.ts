import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, Db, FRENCH, lane, signIn } from './support'

// Collection management in the Manager: create (draft), rename, publish, delete an unused one. Each test creates its
// own collection through the UI; the database must hold what the confirmation said. French interface.

test.use({ storageState: FRENCH })

let db: Db
let count = 0
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

const toast = (page: Page, text: string) => page.getByRole('status').getByText(text)

function names(label: string) {
  count += 1
  return { nameFr: `Collection fictive DEMO ${lane.run} ${label} ${count}`, nameAr: `مجموعة خيالية ${count}`, stableId: `demo-${lane.run}-${label}-${count}` }
}

/** Creates a draft collection from the list page; returns its id (from its row link). */
async function createCollection(page: Page, label: string) {
  const collection = names(label)
  await page.goto('/manager/collections')
  await expect(page.getByRole('heading', { level: 1, name: 'Collections' })).toBeVisible()
  await page.getByRole('button', { name: 'Nouvelle collection' }).click()
  const form = page.getByRole('dialog')
  await form.locator('#collection-name-fr').fill(collection.nameFr)
  await form.locator('#collection-name-ar').fill(collection.nameAr)
  await form.locator('#collection-identifier').fill(collection.stableId)
  await form.getByRole('button', { name: 'Enregistrer en brouillon' }).click()
  await expect(toast(page, `Collection « ${collection.nameFr} » créée en brouillon.`)).toBeVisible()
  const link = page.getByRole('row', { name: new RegExp(collection.nameFr) }).getByRole('link', { name: collection.nameFr })
  const id = Number((await link.getAttribute('href'))?.split('/').pop())
  expect(Number.isSafeInteger(id) && id > 0, 'the new collection has a page').toBe(true)
  return { ...collection, id }
}

async function openDetail(page: Page, id: number, name: string) {
  await page.goto(`/manager/collections/${id}`)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Modifier', exact: true })).toBeEnabled()
}

test('creates a draft collection', async ({ page }) => {
  await signIn(page)
  const created = await createCollection(page, 'create')
  await expect(page.getByRole('row', { name: new RegExp(created.nameFr) })).toContainText('Brouillon')
  expect(await db.collection(created.id)).toEqual({ status: 'draft', stable_id: created.stableId, nameFr: created.nameFr, nameAr: created.nameAr })
})

test('renames a collection', async ({ page }) => {
  await signIn(page)
  const created = await createCollection(page, 'rename')
  await openDetail(page, created.id, created.nameFr)
  await page.getByRole('button', { name: 'Modifier', exact: true }).click()
  const form = page.getByRole('dialog')
  await expect(form.locator('#collection-identifier')).toBeDisabled()
  const renamed = `${created.nameFr} renommée`
  await form.locator('#collection-name-fr').fill(renamed)
  await form.locator('#collection-name-ar').fill('مجموعة معدلة')
  await form.getByRole('button', { name: 'Enregistrer en brouillon' }).click()
  await expect(toast(page, `Collection « ${renamed} » enregistrée.`)).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible()
  expect(await db.collection(created.id)).toEqual({ status: 'draft', stable_id: created.stableId, nameFr: renamed, nameAr: 'مجموعة معدلة' })
})

test('publishes a draft collection', async ({ page }) => {
  await signIn(page)
  const created = await createCollection(page, 'publish')
  await openDetail(page, created.id, created.nameFr)
  await page.getByRole('button', { name: 'Modifier', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer et publier' }).click()
  await expect(toast(page, `Collection « ${created.nameFr} » publiée.`)).toBeVisible()
  await expect(page.locator('.v2-detail__pre')).toContainText('Publié')
  expect((await db.collection(created.id))?.status).toBe('published')
})

test('deletes an unused collection', async ({ page }) => {
  await signIn(page)
  const created = await createCollection(page, 'delete')
  await openDetail(page, created.id, created.nameFr)
  await page.getByRole('button', { name: 'Supprimer la collection' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText(`Supprimer « ${created.nameFr} » ?`)
  await confirm.getByRole('button', { name: 'Supprimer', exact: true }).click()
  await expect(page, 'a confirmed deletion returns to the list').toHaveURL(/\/manager\/collections$/)
  await expect(toast(page, `Collection « ${created.nameFr} » supprimée.`)).toBeVisible()
  expect(await db.collection(created.id), 'the collection row is gone').toBeUndefined()
})
