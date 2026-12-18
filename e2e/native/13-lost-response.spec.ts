import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'

import { annotateTopology, Db, FRENCH, lane } from './support'

// A creation the database committed, whose response the browser loses, is reconciled by its receipt: native sign-in
// (/manager/api/auth/login), the Manager as djs_v3_manager, the creation function (djs_create_bilingual_draft) and its
// receipt. The browser intercepts the nonce-bound creation, lets it reach the Manager and the database, reads the
// committed row, then aborts the connection, so the page never sees the 201; the form must then confirm through the
// receipt lookup. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('reconciles a committed creation whose response is lost in the browser', async ({ page }) => {
  test.setTimeout(180_000)
  const slug = `demo-${lane.run}-lost-response-${randomUUID().slice(0, 8)}`
  let forwardedStatus: number | undefined
  let operationId = ''
  let committedId = 0
  let intercepted = 0
  let aborted = 0
  const failures: string[] = []
  page.on('requestfailed', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/manager/api/products' && request.headers()['x-djs-nonce']) failures.push(request.failure()?.errorText ?? '')
  })
  const login = await page.request.post(`${lane.managerOrigin}/manager/api/auth/login`, {
    headers: { origin: lane.managerOrigin },
    data: { email: process.env.DJS_OWNER_EMAIL!, password: process.env.DJS_OWNER_PASSWORD! },
  })
  expect(login.status(), 'the native sign-in').toBe(200)
  // The four-step editor; the texts are on its Détails step.
  await page.goto('/manager/new')
  await expect(page.getByRole('button', { name: /^Continuer/ })).toBeEnabled()
  await page.getByRole('button', { name: /^Continuer/ }).click()
  await page.locator('input[name=slug]').fill(slug)
  await page.locator('input[name=nameFr]').fill(`Bague fictive DEMO ${lane.run} réponse perdue`)
  await page.locator('input[name=nameAr]').fill('خاتم خيالي')
  await page.locator('textarea[name=descriptionFr]').fill('Pièce fictive de démonstration, aucune vente réelle.')
  await page.locator('textarea[name=descriptionAr]').fill('قطعة خيالية للعرض فقط.')
  await page.route('**/manager/api/products', async (route) => {
    const request = route.request()
    if (request.method() !== 'POST' || !request.headers()['x-djs-nonce']) return route.continue()
    intercepted++
    const response = await route.fetch()
    forwardedStatus = response.status()
    committedId = (await response.json() as { productId: number }).productId
    const pending = await page.evaluate(() => localStorage.getItem('djs-create-pending-operation-v1'))
    operationId = (JSON.parse(pending!) as { operationId: string }).operationId
    const committed = await db.rows<{ id: number; status: string; product_id: number }>(
      'SELECT p.id, p._status::text AS status, r.product_id FROM public.jewelry_products p JOIN public.djs_creation_receipts r ON r.product_id = p.id WHERE p.slug = $1 AND r.operation_id = $2', [slug, operationId])
    expect(committed, 'the database committed the draft and its receipt before the response was lost').toEqual([{ id: committedId, status: 'draft', product_id: committedId }])
    await route.abort('connectionreset')
    aborted++
  })
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
  await expect(page.locator('.v2-editor__creation [role=status]')).toHaveText('Reçu confirmé pour cette demande.')
  expect(forwardedStatus, 'the Manager answered the creation').toBe(201)
  expect(intercepted).toBe(1)
  expect(aborted).toBe(1)
  expect(failures).toHaveLength(1)
  expect(failures[0]).toMatch(/ERR_CONNECTION_RESET/i)
  expect(operationId).toMatch(/^[0-9a-f-]{36}$/)
  await expect(page.getByRole('link', { name: 'Ouvrir le produit pour vérification' })).toHaveAttribute('href', `/manager/${committedId}/edit`)
  expect(await page.evaluate(() => localStorage.getItem('djs-create-pending-operation-v1')), 'the pending operation is cleared once confirmed').toBeNull()
  expect(await db.rows('SELECT id, _status::text AS status FROM public.jewelry_products WHERE slug = $1', [slug])).toEqual([{ id: committedId, status: 'draft' }])
  expect(await db.creationReceipts(committedId), 'one receipt').toBe(1)
  await page.getByRole('link', { name: 'Ouvrir le produit pour vérification' }).click()
  await expect(page).toHaveURL(new RegExp(`/manager/${committedId}/edit$`), { timeout: 60_000 })
  await expect(page.locator('input[name=nameFr]')).toHaveValue(`Bague fictive DEMO ${lane.run} réponse perdue`, { timeout: 60_000 })
  expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.jewelry_products WHERE slug = $1', [slug]))[0].n, 'still one draft').toBe(1)
})
