import { expect, test, type Page } from '@playwright/test'

import { anonymousContext, addLibraryPhotos, annotateTopology, chooseCollectionAndScene, createDraft, Db, demoTexts, describePhoto, FRENCH, hide, lane, next, NO_STOREFRONT, openEditor, publish, saveEditor, signIn, storefrontProduct, type LibraryPhoto } from './support'

// Bilingual version integrity: no version row pairs one save's French with another save's Arabic.
//
// A draft save that changes both languages writes two version rows, French first, then the Arabic one merged from the
// French version (database/v3/profile/06-020-draft-move.sql). An earlier version of that write kept the previous save's
// Arabic text in the French row: a pair no save submitted, which the history listed, a restore made the draft and a
// publication put in the catalogue. The French row now carries the request's Arabic texts too. Tests 1 to 4 guard that
// property through the history, a restore and a publication; the two controls show that the same checks accept a
// history without a mixed version.
//
// Every write goes through the Manager's UI; the database is read only to verify, in read-only transactions (Db).
// French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

// ---- Which save a text came from ----

type Language = 'fr' | 'ar'
/** The four texts of a product, as one save submitted them (a save sends the whole form, both languages). */
type Texts = { nameFr: string; descriptionFr: string; nameAr: string; descriptionAr: string }
type StoredTexts = { [Field in keyof Texts]: string | null }
/** The languages each save after the creation types anew; the other language is sent as the form shows it. */
type Plan = readonly (readonly Language[])[]

const BOTH_LANGUAGES: Plan = [['fr', 'ar'], ['fr', 'ar']]
const ONE_LANGUAGE_AT_A_TIME: Plan = [['fr'], ['ar']]

type Base = { nameFr: string; nameAr: string }
/** Fictional texts that name their save: save 0 is the creation. */
const french = (base: Base, save: number) => ({ nameFr: `${base.nameFr} enregistrement ${save}`, descriptionFr: `Pièce fictive de démonstration, aucune vente réelle. Enregistrement ${save}.` })
const arabic = (base: Base, save: number) => ({ nameAr: `${base.nameAr} حفظ ${save}`, descriptionAr: `قطعة خيالية للعرض فقط. حفظ ${save}.` })

/** The saves that submitted exactly this French, and exactly this Arabic. `oneSave`: some save submitted both together. */
type Origin = { fr: number[]; ar: number[]; oneSave: boolean }

function originOf(saves: readonly Texts[], texts: StoredTexts): Origin {
  const fr = saves.flatMap((save, n) => (save.nameFr === texts.nameFr && save.descriptionFr === texts.descriptionFr ? [n] : []))
  const ar = saves.flatMap((save, n) => (save.nameAr === texts.nameAr && save.descriptionAr === texts.descriptionAr ? [n] : []))
  return { fr, ar, oneSave: fr.some((n) => ar.includes(n)) }
}

const said = (saves: readonly number[]) => (saves.length === 0 ? 'no save' : `save ${saves.join(' or ')}`)
const sayOrigin = (origin: Origin) => `French of ${said(origin.fr)} with Arabic of ${said(origin.ar)}`

// ---- Read-only verification queries ----

type VersionRow = StoredTexts & { id: number; latest: boolean | null }

/** Every version row of the product, oldest first: what the history's query lists and what the restore route accepts. */
function versionRows(productId: number): Promise<VersionRow[]> {
  return db.rows<VersionRow>(`SELECT v.id, v.latest, fr.version_name AS "nameFr", fr.version_description AS "descriptionFr",
      ar.version_name AS "nameAr", ar.version_description AS "descriptionAr"
    FROM public._jewelry_products_v v
    LEFT JOIN public._jewelry_products_v_locales fr ON fr._parent_id = v.id AND fr._locale = 'fr'
    LEFT JOIN public._jewelry_products_v_locales ar ON ar._parent_id = v.id AND ar._locale = 'ar'
    WHERE v.parent_id = $1 ORDER BY v.id`, [productId])
}

const textsOf = ({ nameFr, descriptionFr, nameAr, descriptionAr }: StoredTexts): StoredTexts => ({ nameFr, descriptionFr, nameAr, descriptionAr })

/** The Manager's draft: the newest version flagged latest (as Db.latest reads it). */
async function latestDraft(productId: number): Promise<VersionRow> {
  const latest = (await versionRows(productId)).filter((row) => row.latest).at(-1)
  if (!latest) throw new Error(`product ${productId} has no latest version`)
  return latest
}

const restoreReceipts = (productId: number) => db.receipts(productId, 'restore', new Date(0))

// ---- The fixture, through the Manager's UI ----

type Draft = {
  id: number
  slug: string
  /** What each save submitted; index 0 is the creation. */
  saves: Texts[]
  /** The version rows each save wrote, in the order it wrote them. */
  written: number[][]
  /** The latest version after each save. */
  latestAfter: number[]
}

/**
 * Creates a draft (save 0), then saves it once per entry of `plan`, typing new texts in that entry's languages.
 * `completion`: the first save also attaches a library photo and sets the collection, the scene and a fixed price,
 * so that the product can be published. After each save the latest draft must hold what the save submitted:
 * otherwise the fixture is not what the tests say, and the run stops on that, not on the defect.
 */
async function draftWithSaves(page: Page, label: string, plan: Plan, completion?: { photo: LibraryPhoto; price: string }): Promise<Draft> {
  const base = demoTexts(label)
  const saves: Texts[] = [{ ...french(base, 0), ...arabic(base, 0) }]
  const id = await createDraft(page, { slug: base.slug, ...saves[0] })
  const written = [(await versionRows(id)).map((row) => row.id)]
  const latestAfter: number[] = []
  const confirm = async (save: number) => {
    const latest = await latestDraft(id)
    expect(textsOf(latest), `fixture: after save ${save}, the latest draft of product ${id} holds what save ${save} submitted`).toEqual(saves[save])
    latestAfter.push(latest.id)
  }
  await confirm(0)
  for (const [index, languages] of plan.entries()) {
    const save = index + 1
    const complete = save === 1 ? completion : undefined
    const typed: Partial<Texts> = { ...(languages.includes('fr') && french(base, save)), ...(languages.includes('ar') && arabic(base, save)) }
    saves.push({ ...saves[save - 1], ...typed })
    const before = (await versionRows(id)).map((row) => row.id)
    await openEditor(page, id)
    if (complete) {
      await addLibraryPhotos(page, [complete.photo])
      await describePhoto(page, 0, 'Photo fictive 1', 'صورة خيالية 1')
    }
    await next(page)
    await expect(page.getByRole('heading', { name: 'Textes du bijou' })).toBeVisible()
    if (complete) await chooseCollectionAndScene(page)
    for (const [field, value] of Object.entries(typed)) await page.locator(`[name=${field}]`).fill(value)
    if (complete) {
      await next(page)
      await expect(page.getByRole('heading', { name: 'Prix de vente', level: 2 })).toBeVisible()
      await page.locator('input[name=price]').fill(complete.price)
      await next(page)
    }
    await saveEditor(page, id)
    written.push((await versionRows(id)).map((row) => row.id).filter((version) => !before.includes(version)))
    expect(written[save].length, `fixture: save ${save} of product ${id} wrote at least one version row`).toBeGreaterThan(0)
    await confirm(save)
  }
  return { id, slug: base.slug, saves, written, latestAfter }
}

// ---- The history page ----

/** The versions the history page offers for restore, newest first, read from its « Restaurer la version N » buttons. */
async function offeredForRestore(page: Page, productId: number): Promise<number[]> {
  await page.goto(`/manager/${productId}/history`)
  await expect(page.getByRole('heading', { level: 1, name: /^Historique · / })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Page suivante' }), 'the history fits on one page (25 versions)').toHaveCount(0)
  const labels = await page.locator('.v2-history__item').getByRole('button', { name: /^Restaurer/ }).allTextContents()
  const offered = labels.map((label) => Number(/la version ([1-9]\d*)$/.exec(label.trim())?.[1]))
  expect(offered.every((version) => Number.isSafeInteger(version)), `every restore button of product ${productId} names its version`).toBe(true)
  return offered
}

/** Restores one offered version as a draft from the history page; a refusal is stated with the page's own message. */
async function restoreFromHistory(page: Page, productId: number, version: number): Promise<void> {
  const receipts = await restoreReceipts(productId)
  await page.goto(`/manager/${productId}/history`)
  await expect(page.getByRole('heading', { level: 1, name: /^Historique · / })).toBeVisible()
  await page.getByRole('button', { name: `Restaurer la version ${version}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Restaurer cette version en brouillon ?' })
  await dialog.getByRole('button', { name: 'Restaurer en brouillon' }).click()
  await expect(dialog).toHaveCount(0)
  const outcome = page.locator('.v2-history > p[role=status], .v2-history > p[role=alert]')
  await expect(outcome, `the history page answers the restore of version ${version}`).toBeVisible()
  expect(await outcome.textContent(), `restoring version ${version} of product ${productId} is confirmed`).toBe('Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.')
  expect(await restoreReceipts(productId), 'the restore is one native operation').toBe(receipts + 1)
}

/** The saves whose text of one language a catalogue piece page shows (its name and its description). */
async function shownOnStorefront(shop: Page, draft: Draft, language: Language): Promise<number[]> {
  const response = await shop.goto(storefrontProduct(draft.slug, language))
  expect(response?.status(), `the published product ${draft.id} has its storefront page (${language})`).toBe(200)
  const name = ((await shop.locator('h1').textContent()) ?? '').trim()
  const shown: number[] = []
  for (const [save, texts] of draft.saves.entries()) {
    const [expectedName, description] = language === 'fr' ? [texts.nameFr, texts.descriptionFr] : [texts.nameAr, texts.descriptionAr]
    if (name === expectedName && await shop.getByText(description, { exact: true }).count() > 0) shown.push(save)
  }
  return shown
}

// ---- Tests 1 to 4: the safe property. ----

test.describe('bilingual saves leave no mixed version', () => {
  test('1 · every version row of the product, which the history lists for restore, holds French and Arabic from the same save', async ({ page }) => {
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-rows', BOTH_LANGUAGES)
    const rows = await versionRows(draft.id)
    const mixed = rows.filter((row) => !originOf(draft.saves, row).oneSave)
    expect(mixed.map((row) => `version ${row.id}: ${sayOrigin(originOf(draft.saves, row))}`),
      `product ${draft.id} (save 0 is the creation; saves 1 and 2 each changed both languages): ${rows.length} version rows (${rows.map((row) => row.id).join(', ')}), of which ${mixed.length} hold French and Arabic that no save submitted together`).toEqual([])
  })

  test('2 · the history page offers no version whose two languages come from different saves', async ({ page }) => {
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-history', BOTH_LANGUAGES)
    const rows = new Map((await versionRows(draft.id)).map((row) => [row.id, row]))
    const offered = await offeredForRestore(page, draft.id)
    expect(offered.length, `the history page of product ${draft.id} offers its versions`).toBeGreaterThan(0)
    expect(offered.filter((version) => !rows.has(version)), 'every offered version is a version row of this product').toEqual([])
    const mixed = offered.filter((version) => !originOf(draft.saves, rows.get(version)!).oneSave)
    expect(mixed.map((version) => `version ${version}: ${sayOrigin(originOf(draft.saves, rows.get(version)!))}`),
      `product ${draft.id}: /manager/${draft.id}/history offers ${offered.length} versions for restore (${offered.join(', ')}), of which ${mixed.length} hold French and Arabic that no save submitted together`).toEqual([])
  })

  test('3 · restoring any offered version yields a latest draft whose two languages come from one save', async ({ page }) => {
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-restore', BOTH_LANGUAGES)
    const offered = await offeredForRestore(page, draft.id)
    expect(offered.length, `the history page of product ${draft.id} offers its versions`).toBeGreaterThan(0)
    const mixed: string[] = []
    // Oldest first; each restore adds a version, and the versions offered before the first restore are the ones tried.
    for (const version of [...offered].reverse()) {
      await restoreFromHistory(page, draft.id, version)
      const latest = await latestDraft(draft.id)
      const origin = originOf(draft.saves, latest)
      if (!origin.oneSave) mixed.push(`restoring version ${version} left the latest draft (version ${latest.id}) with ${sayOrigin(origin)}`)
    }
    expect(mixed, `product ${draft.id}: each of the ${offered.length} offered versions (${offered.join(', ')}) was restored from the history page; ${mixed.length} restores left a draft whose French and Arabic no save submitted together`).toEqual([])
  })

  test('4 · after such a restore and a publication, the storefront shows the same save in French and in Arabic', async ({ page, browser }) => {
    test.skip(!lane.storefront, NO_STOREFRONT)
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-public', BOTH_LANGUAGES, { photo: (await db.freePhotos(1))[0], price: '1 310,00' })
    // The oldest version the last save wrote that the history offers: its French row, the one a mixed pair would be in.
    const offered = await offeredForRestore(page, draft.id)
    const candidates = draft.written[2].filter((version) => offered.includes(version))
    expect(candidates.length, `the history of product ${draft.id} offers a version the last save wrote`).toBeGreaterThan(0)
    const restored = Math.min(...candidates)
    const restoredOrigin = originOf(draft.saves, (await versionRows(draft.id)).find((row) => row.id === restored)!)
    await restoreFromHistory(page, draft.id, restored)
    const title = (await latestDraft(draft.id)).nameFr ?? ''
    const visitor = await anonymousContext(browser, lane.storefrontOrigin)
    try {
      await publish(page, draft.id, title)
      const shop = await visitor.newPage()
      const frenchPage = await shownOnStorefront(shop, draft, 'fr')
      const arabicPage = await shownOnStorefront(shop, draft, 'ar')
      // Soft: what this test published is hidden below whatever it found.
      expect.soft(frenchPage.some((save) => arabicPage.includes(save)),
        `product ${draft.id}: version ${restored} (${sayOrigin(restoredOrigin)}) was restored from the history page and published; the catalogue's French page shows ${said(frenchPage)}, its Arabic page shows ${said(arabicPage)}`).toBe(true)
    } finally {
      await visitor.close()
      if ((await db.main(draft.id)).status === 'published') await hide(page, draft.id, title)
    }
    expect((await db.main(draft.id)).status, 'what this test published is hidden again').toBe('draft')
    expect((await fetch(storefrontProduct(draft.slug))).status, 'and is off the catalogue').toBe(404)
  })
})

// ---- Controls: these must pass. ----

test.describe('controls (must pass)', () => {
  test('a save that changes one language only leaves no mixed version', async ({ page }) => {
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-one-language', ONE_LANGUAGE_AT_A_TIME)
    const rows = await versionRows(draft.id)
    expect(rows.length, 'the creation and the two saves each wrote a version').toBeGreaterThanOrEqual(3)
    expect(rows.filter((row) => !originOf(draft.saves, row).oneSave).map((row) => `version ${row.id}: ${sayOrigin(originOf(draft.saves, row))}`),
      `product ${draft.id}: save 1 changed French only, save 2 Arabic only; every version row holds a pair some save submitted`).toEqual([])
    const offered = await offeredForRestore(page, draft.id)
    // One history entry per save, at display level only: a save writes two rows holding the same pair, and the history
    // lists the newer one only. Every row stays stored; the history offers each save's newest row, and leaves out only an
    // older row of the same save that holds the same four texts as a row it offers.
    const ids = rows.map((row) => row.id)
    expect(offered.filter((version) => !ids.includes(version)), 'every offered version is a version row of this product').toEqual([])
    for (const [save, versions] of draft.written.entries()) expect(offered, `the history offers save ${save}'s newest row`).toContain(Math.max(...versions))
    const twinOfOffered = (row: VersionRow) => draft.written.some((versions) => versions.includes(row.id)
      && rows.some((other) => other.id > row.id && versions.includes(other.id) && offered.includes(other.id) && JSON.stringify(textsOf(other)) === JSON.stringify(textsOf(row))))
    expect(rows.filter((row) => !offered.includes(row.id) && !twinOfOffered(row)).map((row) => row.id),
      'a row the history leaves out is an older twin, from the same save, of a row it offers').toEqual([])
  })

  test('restoring a version that holds one save in both languages gives that save back', async ({ page }) => {
    await signIn(page)
    const draft = await draftWithSaves(page, 'vi-restore-whole', BOTH_LANGUAGES)
    // The latest version after save 1: the whole draft as that save left it.
    const whole = draft.latestAfter[1]
    const row = (await versionRows(draft.id)).find((candidate) => candidate.id === whole)!
    expect(textsOf(row), `version ${whole} of product ${draft.id} holds save 1 in both languages`).toEqual(draft.saves[1])
    expect(textsOf(await latestDraft(draft.id)), 'the draft holds save 2 before the restore').toEqual(draft.saves[2])
    await restoreFromHistory(page, draft.id, whole)
    expect(textsOf(await latestDraft(draft.id)), `restoring version ${whole} gives save 1 back, in both languages`).toEqual(draft.saves[1])
  })
})
