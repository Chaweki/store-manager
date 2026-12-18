import { expect, test } from '@playwright/test'

import { addLibraryPhotos, annotateTopology, chooseCollectionAndScene, createDraft, Db, demoTexts, describePhoto, FRENCH, next, openEditor, photoNames, saveEditor, selectPhoto, signIn } from './support'

// Editing a product and managing its photos: library photos attached, described in both languages, reordered, made
// primary and removed; texts and price changed. Each save is a native `draft-save` (its receipt proves the native
// path), and the database holds exactly what the editor showed. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** A step change of the editor saves too, so a save is one or more `draft-save` receipts; and nothing else. */
async function draftSaves(db: Db, id: number, since: Date): Promise<number> {
  const kinds = await db.rows<{ kind: string }>('SELECT DISTINCT operation_kind AS kind FROM public.djs_product_operation_receipts WHERE product_id = $1 AND committed_at >= $2', [id, since])
  expect(kinds.map((row) => row.kind), 'every receipt since is a draft-save').toEqual(kinds.length ? ['draft-save'] : [])
  return db.receipts(id, 'draft-save', since)
}
test('attaches, describes, reorders and removes library photos and edits texts and price, as native draft saves', async ({ page }) => {
  const since = new Date()
  const texts = demoTexts('edit')
  const [first, second, third] = await db.freePhotos(3)
  await signIn(page)
  const id = await createDraft(page, texts)

  // First save: three library photos with their descriptions, collection, scene and a fixed price. The creation opens
  // the draft's review page, so the editor is opened first.
  await openEditor(page, id)
  await addLibraryPhotos(page, [first, second, third])
  await expect(photoNames(page)).toHaveText([new RegExp(`^${first.filename}`), new RegExp(`^${second.filename}`), new RegExp(`^${third.filename}`)])
  await describePhoto(page, 0, 'Vue de face, or jaune fictif', 'منظر أمامي')
  await describePhoto(page, 1, 'Vue de profil', 'منظر جانبي')
  await describePhoto(page, 2, 'Détail du chaton', 'تفصيل')
  await next(page)
  await chooseCollectionAndScene(page)
  await next(page)
  await page.locator('input[name=price]').fill('1 200,00')
  await next(page)
  await saveEditor(page, id)

  let latest = await db.latest(id)
  expect(latest?.photos).toEqual([
    { media: first.id, alt_fr: 'Vue de face, or jaune fictif', alt_ar: 'منظر أمامي' },
    { media: second.id, alt_fr: 'Vue de profil', alt_ar: 'منظر جانبي' },
    { media: third.id, alt_fr: 'Détail du chaton', alt_ar: 'تفصيل' },
  ])
  expect(latest?.price_minor).toBe('120000')
  for (const photo of [first, second, third]) expect(await db.mediaOwner(photo.id), `${photo.filename} is claimed by the product`).toBe(id)
  const firstSaves = await draftSaves(db, id, since)
  expect(firstSaves, 'the save is a native draft-save').toBeGreaterThanOrEqual(1)

  // Second save: the third photo becomes primary, the second moves after the first, the first is removed;
  // a description, the French name and the price change.
  await openEditor(page, id)
  await expect(photoNames(page)).toHaveText([new RegExp(`^${first.filename}`), new RegExp(`^${second.filename}`), new RegExp(`^${third.filename}`)])
  await selectPhoto(page, 2)
  await page.getByRole('button', { name: 'Définir comme principale' }).click()
  await expect(photoNames(page)).toHaveText([new RegExp(`^${third.filename}`), new RegExp(`^${first.filename}`), new RegExp(`^${second.filename}`)])
  await selectPhoto(page, 2)
  await page.getByRole('button', { name: 'Déplacer avant' }).click()
  await expect(photoNames(page)).toHaveText([new RegExp(`^${third.filename}`), new RegExp(`^${second.filename}`), new RegExp(`^${first.filename}`)])
  await selectPhoto(page, 2)
  await page.getByRole('button', { name: 'Retirer', exact: true }).click()
  await expect(photoNames(page)).toHaveText([new RegExp(`^${third.filename}`), new RegExp(`^${second.filename}`)])
  await describePhoto(page, 1, 'Vue de profil, lumière douce', 'منظر جانبي بضوء خافت')
  await next(page)
  const renamed = `${texts.nameFr} retouchée`
  await page.locator('input[name=nameFr]').fill(renamed)
  await next(page)
  await page.locator('input[name=price]').fill('1 350,50')
  await next(page)
  await saveEditor(page, id)

  latest = await db.latest(id)
  expect(latest?.photos).toEqual([
    { media: third.id, alt_fr: 'Détail du chaton', alt_ar: 'تفصيل' },
    { media: second.id, alt_fr: 'Vue de profil, lumière douce', alt_ar: 'منظر جانبي بضوء خافت' },
  ])
  expect(latest).toMatchObject({ nameFr: renamed, price_minor: '135050', status: 'draft' })
  expect(await draftSaves(db, id, since), 'each save is a native draft-save').toBeGreaterThan(firstSaves)

  // The editor reopens on what was saved.
  await openEditor(page, id)
  await expect(photoNames(page)).toHaveText([new RegExp(`^${third.filename}`), new RegExp(`^${second.filename}`)])
  await selectPhoto(page, 1)
  await expect(page.locator('input[name=altFr]')).toHaveValue('Vue de profil, lumière douce')
  await expect(page.locator('input[name=altAr]')).toHaveValue('منظر جانبي بضوء خافت')
})
