import { existsSync } from 'node:fs'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import sharp from 'sharp'

import { addLibraryPhotos, annotateTopology, createDraft, Db, demoTexts, describePhoto, FRENCH, lane, next, openEditor, saveEditor, signIn } from './support'

// Photo upload, native through the Manager's media definer: a generated, fictional photo uploaded in the Photothèque is
// stored and recorded, then attached to a product through the editor (a native draft-save claims it); a photo the
// server's rules refuse is not recorded. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** A generated, solid-colour, fictional JPEG (no demo asset, no AI image). */
const fictionalJpeg = (side: number) => sharp({ create: { width: side, height: side, channels: 3, background: { r: 186, g: 160, b: 120 } } }).jpeg({ quality: 70 }).toBuffer()

async function openLibrary(page: Page) {
  await page.goto('/manager/photos')
  await expect(page.getByRole('heading', { level: 1, name: 'Photothèque' })).toBeVisible()
}

test('uploads a fictional photo to the Photothèque, then attaches it to a product', async ({ page }) => {
  const since = new Date()
  const base = `demo-${lane.run}-upload`
  await signIn(page)
  await openLibrary(page)
  const answer = page.waitForResponse((response) => new URL(response.url()).pathname === '/manager/api/photos' && response.request().method() === 'POST')
  await page.getByLabel('Choisir des photos').setInputFiles({ name: `${base}.jpg`, mimeType: 'image/jpeg', buffer: await fictionalJpeg(900) })
  expect((await answer).status(), 'the upload is created').toBe(201)
  await expect(page.getByRole('status').filter({ hasText: '1 photo ajoutée.' })).toBeVisible({ timeout: 60_000 })

  const [stored] = await db.mediaNamed(base)
  expect(stored, 'the photo is recorded').toBeTruthy()
  expect(stored).toMatchObject({ width: '900', height: '900', mime_type: 'image/jpeg', owner: null })
  expect(existsSync(path.resolve(lane.mediaDirectory, stored.filename)), 'the photo is stored in the lane\'s local media storage').toBe(true)
  // And it is served back through the Manager's private preview of the owner.
  expect((await page.request.get(`/jewelry-media/${stored.id}?preview=1`)).status(), 'the owner previews the stored photo').toBe(200)
  await page.locator('.v2-library input[type=search]').fill(base)
  await expect(page.getByRole('button', { name: `Aperçu de ${stored.filename}` })).toBeVisible()

  // Attached through the editor's picker, described, saved: the draft save claims it for the product.
  const texts = demoTexts('uploaded')
  const id = await createDraft(page, texts)
  // The creation opens the draft's review page: the editor is opened first.
  await openEditor(page, id)
  await addLibraryPhotos(page, [{ id: stored.id, filename: stored.filename }])
  await describePhoto(page, 0, 'Photo fictive envoyée', 'صورة خيالية مرسلة')
  await next(page)
  await saveEditor(page, id)
  expect((await db.latest(id))?.photos, 'the draft shows the uploaded photo').toEqual([{ media: stored.id, alt_fr: 'Photo fictive envoyée', alt_ar: 'صورة خيالية مرسلة' }])
  expect(await db.mediaOwner(stored.id), 'the product claims it').toBe(id)
  // The step change saves too: one or more draft-save receipts, and no other kind.
  expect(await db.receipts(id, 'draft-save', since)).toBeGreaterThanOrEqual(1)
  expect((await db.rows<{ kind: string }>('SELECT DISTINCT operation_kind AS kind FROM public.djs_product_operation_receipts WHERE product_id = $1 AND committed_at >= $2', [id, since])).map((row) => row.kind)).toEqual(['draft-save'])
})

test('refuses a photo the server\'s rules refuse, and records nothing', async ({ page }) => {
  const base = `demo-${lane.run}-too-small`
  await signIn(page)
  await openLibrary(page)
  // The Photothèque checks only the type and the size; the server checks the image (400 to 8 000 px per side).
  const answer = page.waitForResponse((response) => new URL(response.url()).pathname === '/manager/api/photos' && response.request().method() === 'POST')
  await page.getByLabel('Choisir des photos').setInputFiles({ name: `${base}.jpg`, mimeType: 'image/jpeg', buffer: await fictionalJpeg(200) })
  expect((await answer).status(), 'the server refuses it').toBe(400)
  await expect(page.getByRole('status').filter({ hasText: `Impossible de confirmer l’envoi de ${base}.jpg.` })).toBeVisible()
  expect(await db.mediaNamed(base), 'nothing is recorded').toEqual([])
  // The route's own answer, read by the page (the Photothèque does not read the body of a refusal, and Playwright
  // cannot read a body the page left unread).
  const direct = await page.evaluate(async ({ name, bytes }) => {
    const body = new FormData()
    body.set('photo', new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' }))
    const response = await fetch('/manager/api/photos', { method: 'POST', body, credentials: 'same-origin' })
    return { status: response.status, body: await response.json() as unknown }
  }, { name: `${base}.jpg`, bytes: [...await fictionalJpeg(200)] })
  expect(direct).toEqual({ status: 400, body: { error: 'Upload a valid JPEG, PNG or WebP image between 400 and 8000 pixels per side' } })
  expect(await db.mediaNamed(base), 'still nothing is recorded').toEqual([])

  // A file that is not a photo never leaves the browser.
  await page.getByLabel('Choisir des photos').setInputFiles({ name: `${base}.txt`, mimeType: 'text/plain', buffer: Buffer.from('fictif') })
  await expect(page.getByRole('status').filter({ hasText: 'Format refusé (TXT). Utilisez JPEG, PNG ou WebP.' })).toBeVisible()
  expect(await db.mediaNamed(base)).toEqual([])
})
