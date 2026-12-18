import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page, type Request } from '@playwright/test'

import { annotateTopology, choosePreferences, completeDraft, createDraft, Db, demoTexts, FRENCH, lane, next, openEditor, signIn, type ManagerLanguage, type ManagerTheme } from '../native/support'
import { announced, openDialog, ownerCredentials } from './fixture'

// Manager pages refined after the demonstration review: one history entry per draft save, the versioning unchanged;
// the approved statement's caption; the confirmation before leaving an activated calculated price; one usage read for
// « Taux de change »; the layout of « Cours de l’or » and « Taux de change » (the source and card names in the
// interface face, the actions beside the usage line, the narrow layout at 390 px) and their Arabic dates; the
// dashboard's « Compléter » on one line. Pages in French and Arabic, light and dark, at 320/390/768/1024/1440 px with axe
// at 390 and 1440 (WCAG 2.0/2.1 A and AA: automated checks only, which do not establish conformance). The screenshots
// (test-results/, never committed) are review material.
//
// The storefront's compact language menu is not carried over: the catalogue has two languages and no menu.

test.use({ storageState: FRENCH })

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const WIDTHS = [320, 390, 768, 1024, 1440] as const
const PROHIBIT = 'M128,24A104,104,0,1,0,232,128'

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

async function choose(page: Page, language: ManagerLanguage, theme: ManagerTheme = 'light'): Promise<void> {
  await choosePreferences(page.context(), { language, theme })
}

async function box(locator: Locator) {
  const found = await locator.boundingBox()
  if (!found) throw new Error('element without a box')
  return found
}

const fontOf = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).fontFamily)

/** Enters (or replaces) the active 18 k quote in USD through « Cours de l’or » (as e2e/v3/20 does). */
async function setQuote18(page: Page, value: number): Promise<void> {
  await page.goto('/manager/gold-rates')
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('heading', { level: 1, name: 'Cours de l’or' })).toBeVisible()
  await page.getByRole('button', { name: 'Ajouter un cours', exact: true }).first().click()
  const dialog = openDialog(page)
  await dialog.getByLabel('Titre de l’or').selectOption('18')
  await dialog.getByLabel('Monnaie du cours').selectOption('USD')
  await dialog.getByLabel('Cours par gramme').fill(String(value))
  await dialog.getByRole('button', { name: 'Enregistrer le cours' }).click()
  await announced(page, /Cours de l’or 18 carats enregistré/)
}

// ---- The history ----

test('the history lists one entry per draft save; every version row stays stored and viewing writes nothing', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('history')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 250,00' })
  type Row = { id: number; status: string; created: string; texts: string }
  const read = () => db.rows<Row>(`SELECT v.id, v.version__status::text AS status, v.created_at::text AS created,
      (SELECT string_agg(l._locale::text || ':' || coalesce(l.version_name, '') || ':' || coalesce(l.version_description, ''), '|' ORDER BY l._locale)
       FROM public._jewelry_products_v_locales l WHERE l._parent_id = v.id) AS texts
    FROM public._jewelry_products_v v WHERE v.parent_id = $1 ORDER BY v.id`, [id])
  const rows = await read()
  await page.goto(`/manager/${id}/history`)
  await expect(page.getByRole('heading', { level: 1, name: /^Historique · / })).toBeVisible()
  const labels = await page.locator('.v2-history__item').getByRole('button', { name: /^Restaurer/ }).allTextContents()
  const offered = labels.map((label) => Number(/la version ([1-9]\d*)$/.exec(label.trim())?.[1]))
  expect((await read()).map((row) => row.id), 'viewing the history writes no version').toEqual(rows.map((row) => row.id))
  expect(offered.every((version) => rows.some((row) => row.id === version)), 'every entry is a version row of the product').toBe(true)
  expect(offered.length, 'a V3 draft save writes two rows; the history lists fewer entries than rows').toBeLessThan(rows.length)
  expect(offered[0], 'the newest row stands for the newest save').toBe(rows.at(-1)!.id)
  // Each row left out is the first row of a save: the next newer row is a draft written within a second, with the same
  // French and Arabic texts.
  for (const [index, row] of rows.entries()) {
    if (offered.includes(row.id)) continue
    const newer = rows[index + 1]
    expect(newer, `row ${row.id} left out has a newer row`).toBeTruthy()
    expect([row.status, newer.status], `rows ${row.id} and ${newer.id} are drafts`).toEqual(['draft', 'draft'])
    expect(Date.parse(newer.created) - Date.parse(row.created), `rows ${row.id} and ${newer.id} were written within a second`).toBeLessThanOrEqual(1000)
    expect(newer.texts, `rows ${row.id} and ${newer.id} hold the same texts`).toBe(row.texts)
  }
  await page.screenshot({ path: test.info().outputPath('fr-light-history-1280.png'), fullPage: true })
})

// ---- The approved statement and the activated calculated price (the chain of e2e/v3/20, reduced to these checks) ----

test('the approved statement is captioned; leaving the activated calculated price asks first, Escape and « Garder » keep it', async ({ page }) => {
  test.skip(lane.currency !== 'USD', 'this spec prices in USD (direct gold), as e2e/v3/20 does')
  test.setTimeout(600_000)
  await signIn(page)
  await setQuote18(page, 73)
  const texts = demoTexts('calc-caption')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 200,00' })

  // A calculated draft, its making-charge review and its approval (e2e/v3/20 saveCalculatedDraft, reviewMaking, approve).
  await page.goto(`/manager/${id}/calculated-price`)
  await page.waitForLoadState('networkidle')
  const form = page.locator('form.v2-calc__form')
  await form.getByRole('radio', { name: /^Prix de l’or saisi en USD/ }).check()
  await form.getByLabel('Titre de l’or').selectOption('18')
  await form.getByRole('radio', { name: /Or 18 carats · cours n° \d+/ }).check()
  await form.getByLabel('Poids net d’or').fill('4,2')
  await form.getByLabel('Façon', { exact: true }).fill('50')
  await form.getByRole('radio', { name: 'Coût + marge' }).check()
  await form.getByLabel('Marge', { exact: true }).fill('20')
  await form.getByLabel('Mode', { exact: true }).selectOption('exclusive')
  await form.getByLabel('Taux de taxe').fill('5,5')
  await page.getByTestId('calc-save').click()
  await announced(page, 'Brouillon de prix calculé enregistré · Révision 1')
  await page.getByRole('button', { name: /^(Examiner|Remplacer l’examen de) la façon…$/ }).click()
  let dialog = openDialog(page)
  await dialog.getByRole('radio', { name: /Ne comprend aucun des frais détaillés/ }).check()
  await dialog.getByLabel('Pièce justificative (référence)').fill('Devis fictif DEMO')
  await dialog.getByLabel('Motif').fill('Montage seul, aucun frais détaillé.')
  await dialog.getByRole('button', { name: 'Enregistrer l’examen' }).click()
  await announced(page, 'Examen de la façon enregistré pour la révision 1.')
  await page.getByRole('button', { name: 'Approuver le prix calculé…' }).click()
  dialog = openDialog(page)
  await dialog.getByLabel('Juridiction déclarée (code pays ISO, ex. AE)').fill('AE')
  await dialog.getByRole('checkbox', { name: 'Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul' }).check()
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Approuver sans publier' }).click()
  await announced(page, 'Prix calculé approuvé pour la révision 1')

  // The caption says the statement is the text as approved, then, in Arabic, the same in Arabic.
  const caption = page.getByTestId('approval-statement-caption')
  await expect(caption).toContainText('Énoncé tel qu’approuvé le')
  await expect(caption).toContainText('Le prix en vente aujourd’hui est indiqué ci-dessous.')
  await choose(page, 'ar')
  await page.reload()
  await expect(page.getByTestId('approval-statement-caption')).toContainText('النص كما اعتُمد في')
  await page.screenshot({ path: test.info().outputPath('ar-light-calculated-caption-1280.png'), fullPage: true })
  await choose(page, 'fr')
  await page.reload()

  // The activation (password asked again).
  await page.getByRole('button', { name: 'Activer le prix calculé…' }).click()
  dialog = openDialog(page)
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Activer sans publier' }).click()
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: 'Prix de vente et activation', exact: true }) }).first()).toContainText('Activé — non publié')
  expect((await db.latest(id))?.pricing_method, 'the draft holds the activated calculated price').toBe('calculated')

  // The price step of the editor.
  await openEditor(page, id)
  await next(page)
  await expect(page.getByRole('heading', { name: 'Textes du bijou' })).toBeVisible()
  await next(page)
  await expect(page.getByRole('heading', { name: 'Prix de vente', level: 2 })).toBeVisible()
  const calculated = page.getByRole('radio', { name: /^Prix calculé/ })
  const fixed = page.getByRole('radio', { name: /^Prix fixe/ })
  await expect(calculated).toBeChecked()
  const confirm = page.getByRole('alertdialog', { name: 'Quitter le prix calculé activé ?' })

  await fixed.click()
  await expect(confirm).toBeVisible()
  expect(await confirm.evaluate((element) => element.contains(document.activeElement)), 'the confirmation holds the focus').toBe(true)
  await expect(confirm).toContainText('activation n°')
  await page.screenshot({ path: test.info().outputPath('fr-light-n2-confirmation-1280.png') })
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(calculated, 'Escape keeps the calculated price').toBeChecked()

  await fixed.click()
  await confirm.getByRole('button', { name: 'Garder le prix calculé' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(calculated, '« Garder le prix calculé » keeps it').toBeChecked()
  // Past the autosave delay (1.5 s), nothing was saved: the draft still holds the calculated price.
  await page.waitForTimeout(3_000)
  expect((await db.latest(id))?.pricing_method, 'a kept calculated price saves nothing').toBe('calculated')

  // From the keyboard: an arrow key on the method group asks too; confirming switches and the draft saves the new method.
  await calculated.focus()
  await page.keyboard.press('ArrowUp')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: /^Passer au prix (fixe|personnalisé)$/ }).click()
  await expect(confirm).toHaveCount(0)
  await expect(calculated).not.toBeChecked()
  await expect.poll(async () => (await db.latest(id))?.pricing_method, { message: 'the draft saves the method chosen', timeout: 20_000 }).not.toBe('calculated')
  // Once saved, the form offers « Prix calculé » no more, as the confirmation said, without a reload.
  await expect(calculated, 'the saved draft offers « Prix calculé » no more').toHaveCount(0)
})

// ---- « Cours de l’or » and « Taux de change » ----

test('« Cours de l’or » and « Taux de change »: their layout, one usage read, Arabic dates, five widths, fr/ar, light/dark, axe', async ({ page }) => {
  test.setTimeout(1_200_000)
  await signIn(page)
  await setQuote18(page, 74)

  // A fictional rate source and one rate, through the page's own dialogs (password asked at each write).
  const label = `Banque essai ${Date.now() % 100000} (fictive)`
  await page.goto('/manager/exchange-rates')
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Ajouter une source', exact: true }).first().click()
  let dialog = openDialog(page)
  await dialog.getByLabel('Nom de la source').fill(label)
  await dialog.getByRole('radio', { name: /^Officiel/ }).check()
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Ajouter la source' }).click()
  await announced(page, `Source ajoutée : ${label}`)
  await page.getByRole('button', { name: `Ajouter un taux à la source ${label}` }).filter({ visible: true }).first().click()
  dialog = openDialog(page)
  await dialog.getByLabel('Monnaie de départ').selectOption('EUR')
  await dialog.getByLabel('Monnaie d’arrivée').selectOption('USD')
  await dialog.getByLabel('Nouveau taux').fill('1,08')
  await dialog.getByRole('button', { name: 'Vérifier le taux' }).click()
  dialog = openDialog(page)
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Enregistrer le taux' }).click()
  await announced(page, /Taux de change enregistré/)

  // One usage read for every active source, no per-source impact read. Under `next dev` (the lane's default Manager)
  // reactStrictMode mounts each effect, cleans it up and mounts it again: the first request is aborted by the hook's own
  // cleanup. So the count is of the requests that complete, with at most that one aborted twin (none in a production
  // build).
  const usage: { search: string; outcome: 'finished' | 'failed' }[] = []
  const impact: string[] = []
  const usageOf = (request: Request) => new URL(request.url()).pathname === '/manager/api/pricing/impact/usage'
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/manager/api/pricing/impact') impact.push(new URL(request.url()).search)
  })
  page.on('requestfinished', (request) => { if (usageOf(request)) usage.push({ search: new URL(request.url()).search, outcome: 'finished' }) })
  page.on('requestfailed', (request) => { if (usageOf(request)) usage.push({ search: new URL(request.url()).search, outcome: 'failed' }) })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  const card = page.locator('article.v2-ref__source').filter({ has: page.getByRole('heading', { name: label }) })
  await expect(card.locator('.v2-ref__source-foot .v2-ref__meta')).toContainText('Utilisée par aucun prix approuvé pas encore actif')
  const finished = usage.filter((request) => request.outcome === 'finished')
  expect(finished.length, 'one usage read completes for the page').toBe(1)
  expect(finished[0].search, 'it asks for every active source at once').toMatch(/^\?profile=\d+(&profile=\d+)*$/)
  expect(usage.length - finished.length, 'at most the Strict Mode twin is aborted').toBeLessThanOrEqual(1)
  expect(impact, 'no per-source impact request').toEqual([])

  // At 1440: the source name in the interface face (not the page title's serif); « Désactiver la source » right of
  // the usage line, on the same line, with the prohibition glyph.
  const title = page.getByRole('heading', { level: 1 })
  expect(await fontOf(card.getByRole('heading', { name: label })), 'the source name is not in the serif').not.toBe(await fontOf(title))
  const deactivate = card.getByRole('button', { name: `Désactiver la source ${label}` })
  expect((await deactivate.locator('path').getAttribute('d'))?.startsWith(PROHIBIT), 'the prohibition glyph').toBe(true)
  const meta = await box(card.locator('.v2-ref__source-foot .v2-ref__meta'))
  const button = await box(deactivate)
  expect(button.x, '« Désactiver la source » is right of the usage line').toBeGreaterThan(meta.x + meta.width - 1)
  expect(Math.abs((button.y + button.height / 2) - (meta.y + meta.height / 2)), 'and on the same line').toBeLessThan(button.height / 2)

  // At 390: « Ajouter un taux » and « Désactiver » on one line under the rates; the full name for assistive
  // technology is kept.
  await page.setViewportSize({ width: 390, height: 900 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(deactivate, 'the label shown (innerText; the wide label is display:none)').toHaveText('Désactiver', { useInnerText: true })
  const addRate = card.locator('.v2-ref__foot-actions').getByRole('button', { name: `Ajouter un taux à la source ${label}` })
  const narrowAdd = await box(addRate)
  const narrowOff = await box(deactivate)
  expect(Math.abs(narrowAdd.y - narrowOff.y), '« Ajouter un taux » and « Désactiver » on one line at 390 px').toBeLessThan(4)
  await page.setViewportSize({ width: 1440, height: 900 })

  // « Cours de l’or » at 1440: the card title in the interface face; the karat beside the price; « Mettre à jour » outlined;
  // « Bon à savoir » before « Utilisé par ».
  await page.goto('/manager/gold-rates')
  await page.waitForLoadState('networkidle')
  const goldCard = page.locator('section.v2-gold__card').first()
  expect(await fontOf(goldCard.locator('.v2-ref__source-name')), 'the card title is not in the serif').not.toBe(await fontOf(page.getByRole('heading', { level: 1 })))
  const row = goldCard.locator('.v2-gold__row').first()
  let karat = await box(row.locator('.v2-gold__karat'))
  let price = await box(row.locator('.v2-ref__rate-value'))
  expect(karat.x + karat.width, 'the karat is left of the price').toBeLessThanOrEqual(price.x + 1)
  expect(Math.abs(karat.y - price.y), 'on the same line').toBeLessThan(8)
  await expect(row.getByRole('button', { name: /^Mettre à jour/ })).toHaveClass(/v2-button--secondary/)
  expect(await page.locator('aside.v2-ref__aside h2').allTextContents()).toEqual(['Bon à savoir', 'Utilisé par'])
  await expect(page.locator('.v2-gold__foot-actions')).toBeHidden()

  // At 390: the card title in the serif, as the page title, the karat over the price, the header without buttons, « Ajouter un
  // cours » and « Historique » under the cards across the width.
  await page.setViewportSize({ width: 390, height: 900 })
  await page.reload()
  await page.waitForLoadState('networkidle')
  expect(await fontOf(goldCard.locator('.v2-ref__source-name')), 'below 768 px the card title is in the serif').toBe(await fontOf(page.getByRole('heading', { level: 1 })))
  karat = await box(row.locator('.v2-gold__karat'))
  price = await box(row.locator('.v2-ref__rate-value'))
  expect(karat.y + karat.height, 'the karat is above the price').toBeLessThanOrEqual(price.y + 1)
  await expect(page.locator('.v2-gold__head-actions')).toBeHidden()
  const foot = page.locator('.v2-gold__foot-actions')
  await expect(foot.getByRole('button', { name: 'Ajouter un cours' })).toBeVisible()
  await expect(foot.getByRole('button', { name: 'Historique' })).toBeVisible()
  const main = await box(page.locator('.v2-ref__main'))
  expect((await box(foot.getByRole('button', { name: 'Ajouter un cours' }))).width, 'across the width').toBeGreaterThan(main.width - 2)
  await foot.getByRole('button', { name: 'Historique' }).click()
  await expect(page.getByRole('heading', { name: 'Historique des cours' })).toBeVisible()

  // In Arabic, the dates are written in Arabic with the zone label translated.
  await choose(page, 'ar')
  await page.reload()
  const time = page.locator('section.v2-gold__card .v2-gold__pick time').first()
  await expect(time).toContainText('بتوقيت باريس')
  await expect(time).not.toContainText('heure de Paris')
  expect(await time.textContent(), 'an Arabic month, not a French one').toMatch(/[؀-ۿ]{3,}/)

  // The matrix: both pages and « Prix », fr and ar, light and dark, five widths; no horizontal overflow; axe at 390 and 1440.
  for (const language of ['ar', 'fr'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      await choose(page, language, theme)
      for (const path of ['/manager/gold-rates', '/manager/exchange-rates', '/manager/pricing']) {
        for (const width of WIDTHS) {
          const name = `${path} ${language}/${theme} at ${width}px`
          await page.setViewportSize({ width, height: 900 })
          await page.goto(path)
          await expect(page.locator('html'), name).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
          await expect(page.locator('html'), name).toHaveAttribute('data-manager-theme', theme)
          await expect(page.locator('h1').first(), name).toBeVisible()
          await page.evaluate(async () => { await document.fonts.ready })
          const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
          expect(scroll, `${name}: horizontal overflow`).toBeLessThanOrEqual(client + 1)
          await page.screenshot({ path: test.info().outputPath(`${language}-${theme}${path.replaceAll('/', '-')}-${width}.png`), fullPage: true })
          if (width === 390 || width === 1440) {
            const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
            expect(violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`), `axe · ${name}`).toEqual([])
          }
        }
      }
    }
  }
})

// ---- « Compléter » ----

test('the dashboard\'s « Compléter » stays on one line beside its draft at 768 to 1440 px, fr and ar', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  const texts = demoTexts('complete-line')
  await createDraft(page, { ...texts, nameFr: `${texts.nameFr} avec un nom de bijou nettement plus long que la colonne` })
  for (const language of ['fr', 'ar'] as const) {
    await choose(page, language)
    for (const width of [768, 900, 1024, 1280, 1440] as const) {
      const name = `dashboard ${language} at ${width}px`
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/manager/dashboard')
      const actions = page.locator('.v2-dashboard__attention-action')
      // The production server streams the page behind its loading state (dashboard/loading.tsx), and React may reveal
      // the streamed content just after the load event: measure the revealed rows, not the hidden streamed copy.
      await expect(actions.first(), `${name}: the dashboard is shown`).toBeVisible()
      await page.evaluate(async () => { await document.fonts.ready })
      expect(await actions.count(), `${name}: drafts to complete are listed`).toBeGreaterThan(0)
      for (const action of await actions.all()) {
        const lines = await action.evaluate((element) => {
          const range = document.createRange()
          range.selectNodeContents(element)
          return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
        })
        expect(lines, `${name}: « Compléter » on one line`).toBe(1)
        const item = await box(action.locator('xpath=..'))
        const own = await box(action)
        expect(own.y + own.height, `${name}: inside its row`).toBeLessThanOrEqual(item.y + item.height + 1)
      }
      if (width === 1024) await page.screenshot({ path: test.info().outputPath(`${language}-light-dashboard-${width}.png`), fullPage: true })
    }
  }
})
