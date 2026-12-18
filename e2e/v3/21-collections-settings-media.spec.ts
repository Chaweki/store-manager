import { expect, test, type Page } from '@playwright/test'

import { addLibraryPhotos, annotateTopology, anonymousContext, completeDraft, createDraft, Db, demoTexts, describePhoto, FRENCH, lane, openEditor, signIn } from '../native/support'
import { announced, removeMediaFile } from './fixture'

// What the shared specs (04 collections, 08 private media, 11 photo upload, 12 move) leave out, on V3:
// a collection in use cannot be deleted; moving a product from a collection's page; the store settings' validation,
// save and revision conflict between two windows; a photo whose file is missing, in delivery and in a product save.
// French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

const settingsRevision = async () => (await db.rows<{ revision: string }>('SELECT revision::text FROM public.store_settings ORDER BY id LIMIT 1'))[0].revision

test('a collection in use cannot be deleted (UI and API); a product moves from a collection\'s page, with its receipt', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('collection-use')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '900,00' })
  const [used] = await db.rows<{ collection_id: number }>('SELECT version_collection_id AS collection_id FROM public._jewelry_products_v WHERE parent_id = $1 AND latest', [id])
  await page.goto(`/manager/collections/${used.collection_id}`)
  await expect(page.getByRole('button', { name: 'Supprimer la collection' })).toBeDisabled()
  const refused = await page.request.delete(`${lane.managerOrigin}/manager/api/collections/${used.collection_id}`, { headers: { origin: lane.managerOrigin } })
  expect(refused.status()).toBe(400)
  expect((await db.collection(used.collection_id))?.status, 'still there').toBeTruthy()

  // Move it to another published collection from that collection's page.
  const target = (await db.publishedCollections()).find((collection) => collection.id !== used.collection_id)!
  const since = new Date(Date.now() - 1000)
  await page.goto(`/manager/collections/${target.id}`)
  await page.getByRole('button', { name: 'Ajouter des bijoux' }).click()
  const dialog = page.getByRole('dialog', { name: `Ajouter à ${target.name}` })
  await dialog.getByLabel('Rechercher').fill(texts.nameFr)
  await dialog.getByRole('checkbox', { name: new RegExp(texts.nameFr) }).check()
  await dialog.getByRole('button', { name: 'Déplacer ce bijou ici' }).click()
  await announced(page, `1 bijou déplacé vers ${target.name}.`)
  expect((await db.rows<{ collection_id: number }>('SELECT version_collection_id AS collection_id FROM public._jewelry_products_v WHERE parent_id = $1 AND latest', [id]))[0].collection_id).toBe(target.id)
  expect(await db.receipts(id, 'collection-move', since), 'one move receipt').toBe(1)
})

async function openSettings(page: Page): Promise<void> {
  await page.goto('/manager/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Paramètres' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enregistrer' })).toBeEnabled()
}

test('store settings: an invalid address is refused in place, a valid save is recorded, a save from a stale window is refused', async ({ page, browser }) => {
  test.setTimeout(240_000)
  await signIn(page)
  await openSettings(page)
  const before = await settingsRevision()
  const address = page.getByLabel('Adresse de demande')
  await address.fill('pas-une-adresse')
  await page.getByRole('button', { name: 'Enregistrer' }).click()
  await expect(address).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByText('Saisissez une adresse complète, par ex. contact@exemple.fr.')).toBeVisible()
  expect(await settingsRevision(), 'nothing saved').toBe(before)

  // A second window opens the same revision before the first saves.
  const other = await anonymousContext(browser)
  try {
    const second = await other.newPage()
    await signIn(second)
    await openSettings(second)
    await address.fill(`demande-${lane.run}@example.invalid`)
    await page.getByRole('button', { name: 'Enregistrer' }).click()
    await announced(page, 'Paramètres enregistrés')
    const saved = await settingsRevision()
    expect(Number(saved)).toBe(Number(before) + 1)
    await second.getByLabel('Nom de la boutique', { exact: false }).last().fill('ميزون أوندين')
    await second.getByRole('button', { name: 'Enregistrer' }).click()
    await announced(second, 'Paramètres modifiés ailleurs')
    expect(await settingsRevision(), 'the stale save wrote nothing').toBe(saved)
  } finally { await other.close() }
})

test('a photo whose file is missing: the owner gets the documented 503, a visitor 404, and a product save naming it is refused with the editor\'s message', async ({ page, browser }) => {
  test.setTimeout(240_000)
  await signIn(page)
  const [photo] = await db.freePhotos(1)
  removeMediaFile(photo.filename)
  // src/cms/native-media-delivery.ts (a deliberate difference from Payload): a missing local file is a logged, empty
  // 503 for the signed-in owner, 404 without a session.
  expect((await page.request.get(`${lane.managerOrigin}/jewelry-media/${photo.id}?preview=1`)).status(), 'the owner\'s preview of a missing file').toBe(503)
  const visitor = await anonymousContext(browser)
  try {
    expect((await visitor.request.get(`${lane.managerOrigin}/jewelry-media/${photo.id}?preview=1`)).status(), 'anonymous').toBe(404)
    expect((await visitor.request.get(`${lane.managerOrigin}/jewelry-media/2147483000`)).status(), 'an unknown photo').toBe(404)
  } finally { await visitor.close() }

  const texts = demoTexts('missing-photo')
  const id = await createDraft(page, texts)
  const revisionsBefore = (await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public._jewelry_products_v WHERE parent_id = $1', [id]))[0].n
  await openEditor(page, id)
  await addLibraryPhotos(page, [photo])
  await describePhoto(page, 0, 'Photo fictive', 'صورة خيالية')
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).first().click({ noWaitAfter: true })
  await expect(page.getByText('Une de ces photos n’est plus disponible. Retirez-la, puis réessayez.').first()).toBeVisible()
  expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public._jewelry_products_v WHERE parent_id = $1', [id]))[0].n, 'no version written').toBe(revisionsBefore)
})
