import { expect, test } from '@playwright/test'

import { annotateTopology, anonymousContext, createDraft, Db, demoTexts, FRENCH, next, openEditor, saveEditor, signIn } from '../native/support'

// A revision conflict between two browser contexts on V3: both open the same product's editor; the first
// saves; the second's save is refused (the product hold's revision check), the editor says so (« Ce bijou a été modifié
// ailleurs »), pauses its autosave and keeps the owner's unsaved input; nothing of the second save is written. French
// interface, in both contexts.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('a save from a stale editor is refused with the conflict message; its unsaved input stays; nothing of it is written', async ({ page, browser }) => {
  test.setTimeout(240_000)
  await signIn(page)
  const texts = demoTexts('conflict')
  const id = await createDraft(page, texts)
  const other = await anonymousContext(browser)
  try {
    const second = await other.newPage()
    await signIn(second)
    // Both editors open on the same revision, on the Détails step.
    await openEditor(page, id)
    await next(page)
    await openEditor(second, id)
    await next(second)
    // The first saves a new French name.
    await page.locator('input[name=nameFr]').fill(`${texts.nameFr} A`)
    await saveEditor(page, id)
    expect((await db.latest(id))?.nameFr).toBe(`${texts.nameFr} A`)
    const versions = (await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public._jewelry_products_v WHERE parent_id = $1', [id]))[0].n
    // The second, still on the earlier revision, types and saves: refused.
    const unsaved = `${texts.nameFr} B, non enregistré`
    await second.locator('input[name=nameFr]').fill(unsaved)
    await second.getByRole('button', { name: 'Enregistrer le brouillon' }).first().click({ noWaitAfter: true })
    await expect(second.getByText('Ce bijou a été modifié ailleurs')).toBeVisible()
    await expect(second.locator('input[name=nameFr]'), 'the unsaved input stays').toHaveValue(unsaved)
    expect((await db.latest(id))?.nameFr, 'the stale save wrote nothing').toBe(`${texts.nameFr} A`)
    // Autosave is paused: after its delay (1.5 s) and more, still nothing written.
    await second.waitForTimeout(4_000)
    expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public._jewelry_products_v WHERE parent_id = $1', [id]))[0].n, 'no version from the stale editor').toBe(versions)
  } finally { await other.close() }
})
