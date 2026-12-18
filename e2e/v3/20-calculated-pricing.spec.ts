import { expect, test, type Page } from '@playwright/test'

import { anonymousContext, annotateTopology, choosePreferences, completeDraft, createDraft, Db, demoTexts, FRENCH, frenchMoney, lane, piecePrice, publish, signIn, storefrontProduct } from '../native/support'
import { announced, openDialog, ownerCredentials } from './fixture'

// The calculated-price chain through the Manager's own UI on V3 (the calculated-pricing contract, unchanged arithmetic):
// a gold quote, a calculated draft, the making-charge review, the approval and the activation, each confirmed with the
// owner's password (each re-authenticates, so the activation comes from another session than the approval), the price
// on the product page and on sale, the duplicate refused, the approval invalidated by a quote change; then a below-basis
// draft that needs its acknowledgement, which a new revision invalidates. Results checked in the database (read only).
// French interface; two steps switch to Arabic and back.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })
// New drafts are engine v2 drafts in any store currency; this spec's own fixtures (the 18 k quote in USD, the
// direct mode, the amounts below) are those of a USD store.
test.skip(lane.currency !== 'USD', 'this spec prices in USD (direct gold): run the lane with its default --lane-currency=USD')

let quoteValue = 70
/** Enters (or replaces) the active 18 k quote through the gold-rates page. */
async function setQuote18(page: Page, value: number): Promise<void> {
  await page.goto('/manager/gold-rates')
  // `next dev` compiles and hydrates after rendering: typed values before hydration are reset by it.
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('heading', { level: 1, name: 'Cours de l’or' })).toBeVisible()
  // One dialog, the karat and the currency chosen in it (a pair that has a quote continues its chain).
  await page.getByRole('button', { name: 'Ajouter un cours', exact: true }).first().click()
  const dialog = openDialog(page)
  await dialog.getByLabel('Titre de l’or').selectOption('18')
  await dialog.getByLabel('Monnaie du cours').selectOption('USD')
  await dialog.getByLabel('Cours par gramme').fill(String(value))
  await dialog.getByRole('button', { name: 'Enregistrer le cours' }).click()
  await announced(page, new RegExp(`Cours de l’or 18 carats enregistré\\s*${value},0000\\s*\\$US par gramme`))
}

type DraftInputs = { weight: string; making: string; markup: string; taxMode: 'exclusive' | 'inclusive'; taxRate: string }
const ABOVE: DraftInputs = { weight: '4,2', making: '50', markup: '20', taxMode: 'exclusive', taxRate: '5,5' }
const BELOW: DraftInputs = { weight: '4,2', making: '50', markup: '0', taxMode: 'inclusive', taxRate: '10' }

/**
 * Saves a calculated draft on the product's calculated-price page (engine v2); waits for the revision.
 * Nothing is chosen in advance, on any revision: the mode (gold priced in the selling currency), then the 18 k quote card,
 * are chosen here every time. On a later revision the previous draft's values reopen as a summary (« Bijou, façon et
 * taxe »): « Modifier ces éléments » opens the fields, which are refilled as typed. « Enregistrer le calcul » sits beside
 * the preview, outside the form element (it names the form with `form=`), and saves directly: no review dialog.
 */
async function saveCalculatedDraft(page: Page, id: number, inputs: DraftInputs, revision: number): Promise<void> {
  await page.goto(`/manager/${id}/calculated-price`)
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const form = page.locator('form.v2-calc__form')
  // No draft, a later revision included, opens with a mode, a quote or a source chosen; until
  // they are, « Enregistrer le calcul » shows as disabled (aria-disabled) with its hint.
  for (const mode of await form.locator('input[name="calc-gold-mode"]').all()) await expect(mode, `no mode is preselected (revision ${revision})`).not.toBeChecked()
  const save = page.getByTestId('calc-save')
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await expect(save).toHaveAccessibleDescription('Choisissez le mode, puis un cours, pour enregistrer.')
  await form.getByRole('radio', { name: /^Prix de l’or saisi en USD/ }).check()
  await form.getByLabel('Titre de l’or').selectOption('18')
  // The quote card's name: its amount, then « Or 18 carats · cours n° … · saisi … », then its freshness.
  await form.getByRole('radio', { name: /Or 18 carats · cours n° \d+/ }).check()
  const edit = form.getByRole('button', { name: 'Modifier ces éléments' })
  if (revision > 1) await edit.click()
  else await expect(edit, 'a first draft opens with its fields').toHaveCount(0)
  await form.getByLabel('Poids net d’or').fill(inputs.weight)
  await form.getByLabel('Façon', { exact: true }).fill(inputs.making)
  // No method is preselected: « Coût + marge » shows the markup field.
  await form.getByRole('radio', { name: 'Coût + marge' }).check()
  await form.getByLabel('Marge', { exact: true }).fill(inputs.markup)
  await form.getByLabel('Mode', { exact: true }).selectOption(inputs.taxMode)
  await form.getByLabel('Taux de taxe').fill(inputs.taxRate)
  await expect(save).not.toHaveAttribute('aria-disabled', 'true')
  await save.click()
  await announced(page, `Brouillon de prix calculé enregistré · Révision ${revision}`)
}

/** The making-charge review: no detailed charge included. */
async function reviewMaking(page: Page, revision: number): Promise<void> {
  await page.getByRole('button', { name: /^(Examiner|Remplacer l’examen de) la façon…$/ }).click()
  const dialog = openDialog(page)
  await dialog.getByRole('radio', { name: /Ne comprend aucun des frais détaillés/ }).check()
  await dialog.getByLabel('Pièce justificative (référence)').fill('Devis fictif DEMO')
  await dialog.getByLabel('Motif').fill('Montage seul, aucun frais détaillé.')
  await dialog.getByRole('button', { name: 'Enregistrer l’examen' }).click()
  await announced(page, `Examen de la façon enregistré pour la révision ${revision}.`)
}

async function approve(page: Page, revision: number): Promise<void> {
  await page.getByRole('button', { name: 'Approuver le prix calculé…' }).click()
  const dialog = openDialog(page)
  await dialog.getByLabel('Juridiction déclarée (code pays ISO, ex. AE)').fill('AE')
  // The confirmation's label is shown, never sent or hashed.
  await dialog.getByRole('checkbox', { name: 'Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul' }).check()
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Approuver sans publier' }).click()
  await announced(page, `Prix calculé approuvé pour la révision ${revision}`)
}

/** The Manager's interface language, chosen as the application stores it (the cookie), then the page read again. */
async function language(page: Page, value: 'fr' | 'ar'): Promise<void> {
  await choosePreferences(page.context(), { language: value })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('dir', value === 'ar' ? 'rtl' : 'ltr')
}

const readiness = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).first()

test('quote, calculated draft, review, approval and activation from a fresh session; the price on the product page and on sale; a duplicate refused; a quote change invalidates the approval', async ({ page }) => {
  test.setTimeout(600_000)
  await signIn(page)
  quoteValue += 1
  await setQuote18(page, quoteValue)
  const texts = demoTexts('calc')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 200,00' })

  await saveCalculatedDraft(page, id, ABOVE, 1)
  // (q × 4.2 + 50) × 1.20 × 1.055, rounded to the cent, as the calculated-pricing arithmetic computes it.
  const gross = Math.round((quoteValue * 4.2 + 50) * 1.2 * 1.055 * 100)
  // The Manager shows amounts with formatMoney (no decimals for a whole amount).
  const display = frenchMoney(String(Math.floor(gross / 100)), gross % 100 === 0 ? null : String(gross % 100).padStart(2, '0'), 'USD')
  await reviewMaking(page, 1)
  // The approval dialog from the keyboard: modal, focus inside and not on « Fermer », Escape closes it and gives the
  // focus back to its trigger.
  const approveTrigger = page.getByRole('button', { name: 'Approuver le prix calculé…' })
  await approveTrigger.focus()
  await page.keyboard.press('Enter')
  const approvalDialog = openDialog(page)
  await expect(approvalDialog).toBeVisible()
  expect(await approvalDialog.evaluate((element) => element.matches(':modal') && element.contains(document.activeElement)), 'the dialog is modal and holds the focus').toBe(true)
  await expect(approvalDialog.getByRole('button', { name: 'Fermer' }), 'the focus does not start on « Fermer »').not.toBeFocused()
  // Forward Tab reaches every control, the first one again after it wraps (a regression check: it used to loop between
  // « Fermer » and the « Détails » summary).
  const stops = {
    jurisdiction: approvalDialog.getByLabel('Juridiction déclarée (code pays ISO, ex. AE)'),
    confirmation: approvalDialog.getByRole('checkbox', { name: 'Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul' }),
    password: approvalDialog.getByLabel('Mot de passe', { exact: true }),
    submit: approvalDialog.getByRole('button', { name: 'Approuver sans publier' }),
  }
  const reached = new Set<string>()
  for (let press = 0; press < 24; press += 1) {
    await page.keyboard.press('Tab')
    for (const [name, stop] of Object.entries(stops)) if (await stop.evaluate((element) => element === document.activeElement)) reached.add(name)
  }
  expect([...reached].sort(), 'forward Tab reaches each control, again after it wraps').toEqual(['confirmation', 'jurisdiction', 'password', 'submit'])
  expect(await approvalDialog.evaluate((element) => element.contains(document.activeElement)), 'Tab stays inside the dialog').toBe(true)
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(approveTrigger, 'the focus returns to the trigger').toBeFocused()
  // In Arabic, the tax confirmation carries its Arabic label; the readiness checks and the trigger are in Arabic too.
  await language(page, 'ar')
  await expect(page.getByTestId('readiness-checks').first()).toContainText('يقبل محرك الحساب العناصر المحفوظة مع السعر المرتبط.')
  await page.getByRole('button', { name: 'اعتماد السعر المحسوب…' }).click()
  const arabicDialog = openDialog(page)
  await expect(arabicDialog.getByRole('checkbox', { name: /أؤكد نمط الضريبة ونسبتها والولاية القضائية المصرّح بها لهذا الحساب/ })).toBeVisible()
  await expect(arabicDialog.getByRole('checkbox', { name: /Je confirme le mode de taxe/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await language(page, 'fr')
  await approve(page, 1)
  const [approval] = await db.rows<{ id: number; session: string }>('SELECT id, auth_session_ref AS session FROM public.calculated_price_approvals WHERE product_id = $1 AND superseded_at IS NULL', [id])
  expect(approval, 'one live approval').toBeTruthy()

  // The activation: the dialog re-authenticates (a new session), then posts the request; the request is kept for the
  // duplicate below.
  let activationBody = ''
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith(`/manager/api/products/${id}/calculated-price-draft/activation`)) activationBody = request.postData() ?? '' })
  await page.getByRole('button', { name: 'Activer le prix calculé…' }).click()
  const dialog = openDialog(page)
  await expect(dialog).toContainText(display)
  // A refused password is named as such; nothing is activated; the password field
  // takes the focus again.
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(`not-the-password-${Date.now()}`)
  await dialog.getByRole('button', { name: 'Activer sans publier' }).click()
  await expect(dialog).toContainText('Mot de passe refusé')
  await expect(dialog).toContainText('Rien n’a été activé. Vérifiez votre mot de passe, puis réessayez.')
  await expect(dialog.getByLabel('Mot de passe', { exact: true })).toBeFocused()
  expect((await db.activations(id)).length, 'a refused password activates nothing').toBe(0)
  await dialog.getByLabel('Mot de passe', { exact: true }).fill(ownerCredentials().password)
  await dialog.getByRole('button', { name: 'Activer sans publier' }).click()
  await expect(readiness(page, 'Prix de vente et activation')).toContainText(new RegExp(`Activé — non publié : ${display.source} \\(activation n° 1`))
  expect(activationBody, 'the activation request was observed').not.toBe('')

  // The database: one activation of this approval, from another session; the draft version carries it; its receipt and
  // its applied V3 product hold.
  const activations = await db.rows<{ id: number; approval_id: number; amount: string; currency: string; other_session: boolean }>(
    `SELECT a.id, a.approval_id, a.amount_minor::text AS amount, a.pricing_currency AS currency, a.auth_session_ref <> $2 AS other_session
     FROM public.calculated_price_activations a WHERE a.product_id = $1`, [id, approval.session])
  expect(activations).toEqual([{ id: expect.any(Number), approval_id: approval.id, amount: String(gross), currency: 'USD', other_session: true }])
  expect(await db.latest(id)).toMatchObject({ pricing_method: 'calculated' })
  expect((await db.rows<{ calculated: string; activation: number }>('SELECT version_calculated_price_minor::text AS calculated, version_calculated_activation_id AS activation FROM public._jewelry_products_v WHERE parent_id = $1 AND latest', [id]))[0])
    .toEqual({ calculated: String(gross), activation: activations[0].id })
  const [receipt] = await db.rows<{ operation_id: string; result_revision: string }>("SELECT operation_id::text, result_revision FROM public.djs_product_operation_receipts WHERE product_id = $1 AND operation_kind = 'calculated-activation'", [id])
  expect(receipt, 'the activation receipt').toBeTruthy()
  expect(await db.rows("SELECT audience, target_id, applied_at IS NOT NULL AS applied FROM public.djs_v3_holds WHERE operation_id = $1::uuid", [receipt.operation_id]))
    .toEqual([{ audience: 'product.activateCalculatedPrice', target_id: id, applied: true }])

  // The Manager's display, then the price on sale after publication (the publication checks the approval again).
  await page.goto(`/manager/${id}`)
  await expect(page.getByRole('main')).toContainText(display)
  await expect(page.getByRole('main')).toContainText('Prix calculé · activation n° 1')
  // With --lane-storefront: an approved and activated price is not a publication: the product is still not public.
  const visitor = lane.storefront ? await anonymousContext(page.context().browser()!, lane.storefrontOrigin) : null
  const shop = visitor ? await visitor.newPage() : null
  if (shop) expect((await shop.goto(storefrontProduct(texts.slug)))?.status(), 'an activated, unpublished price is not public').toBe(404)
  await publish(page, id, texts.nameFr)
  expect(await db.main(id)).toMatchObject({ status: 'published', pricing_method: 'calculated', calculated_price_minor: String(gross) })
  // The public selling price is the activated amount as stored, never recalculated, and no internal input (quote,
  // weight, making charge, markup, tax, review, approval, activation) reaches the public page.
  const publicPrice = frenchMoney(String(Math.floor(gross / 100)), String(gross % 100).padStart(2, '0'), 'USD')
  if (shop) {
    expect((await shop.goto(storefrontProduct(texts.slug)))?.status()).toBe(200)
    await expect(piecePrice(shop)).toHaveText(publicPrice)
    const body = await shop.locator('body').innerText()
    for (const internal of ['Prix calculé', 'activation', 'Approuv', 'Façon', 'Marge', 'Cours de l’or', 'Poids net', 'Juridiction', 'Devis fictif']) expect(body.includes(internal), `the public page shows no « ${internal} »`).toBe(false)
  }

  // A duplicate: the page no longer offers the activation; the same request again, from a freshly re-authenticated
  // session, is refused and activates nothing more.
  await page.goto(`/manager/${id}/calculated-price`)
  await expect(readiness(page, 'Prix de vente et activation')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Activer le prix calculé…' })).toHaveCount(0)
  expect((await page.request.post(`${lane.managerOrigin}/manager/api/auth/reauth`, { headers: { origin: lane.managerOrigin }, data: { password: ownerCredentials().password } })).status()).toBe(200)
  const duplicate = await page.request.post(`${lane.managerOrigin}/manager/api/products/${id}/calculated-price-draft/activation`, { headers: { origin: lane.managerOrigin, 'content-type': 'application/json' }, data: activationBody })
  expect(duplicate.status(), await duplicate.text()).toBe(409)
  expect((await db.activations(id)).length, 'still one activation').toBe(1)

  // A quote change: the approval is stale, the price on sale is kept (it does not follow the gold quote).
  quoteValue += 1
  await setQuote18(page, quoteValue)
  await page.goto(`/manager/${id}/calculated-price`)
  await expect(readiness(page, 'Approbation du prix calculé')).toContainText('Périmée')
  // The stale-approval notice names the new quote and opens the editor; nothing is recalculated for the owner.
  await expect(page.getByTestId('stale-approval')).toContainText('Le cours de l’or a été remplacé')
  await expect(page.getByTestId('stale-recover')).toHaveText(/Recalculer avec le cours n° \d+/)
  // On a price already on sale, the notice says this change activated nothing; it no longer says nothing was ever
  // activated.
  await expect(page.getByTestId('stale-approval')).toContainText('Ce changement n’a rien activé ni publié.')
  await expect(page.getByTestId('stale-approval')).not.toContainText('Rien n’a été activé ni publié')
  await language(page, 'ar')
  await expect(page.getByTestId('stale-approval')).toContainText('لم يُفعِّل هذا التغيير شيئًا ولم ينشر شيئًا.')
  // The price on sale inside that sentence is in Arabic too, with no French left.
  await expect(page.getByTestId('stale-approval').locator('.v2-stale__safe')).toContainText('السعر المحسوب')
  await expect(page.getByTestId('stale-approval').locator('.v2-stale__safe [lang="fr"]')).toHaveCount(0)
  await language(page, 'fr')
  expect(await db.main(id)).toMatchObject({ status: 'published', calculated_price_minor: String(gross) })
  if (shop) {
    await shop.goto(storefrontProduct(texts.slug))
    await expect(piecePrice(shop), 'the public price does not follow the gold quote').toHaveText(publicPrice)
  }
  await visitor?.close()
})

test('a below-basis draft needs its acknowledgement before approval; a new revision needs a new one', async ({ page }) => {
  test.setTimeout(420_000)
  await signIn(page)
  const texts = demoTexts('basis')
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: await db.freePhotos(1), price: '1 200,00' })
  await saveCalculatedDraft(page, id, BELOW, 1)
  await reviewMaking(page, 1)
  const basis = page.getByTestId('readiness-below-basis')
  await expect(basis).toContainText('Prix inférieur à la base de valorisation')
  // Not approvable while unacknowledged.
  await expect(page.getByRole('button', { name: 'Approuver le prix calculé…' })).toHaveCount(0)
  await basis.getByRole('button', { name: 'Accuser réception du prix sous la base…' }).click()
  await page.getByRole('alertdialog', { name: 'Accuser réception du prix sous la base de valorisation ?' }).getByRole('button', { name: 'Enregistrer l’accusé de réception' }).click()
  await expect(basis.getByRole('group', { name: 'Accusé de réception enregistré' })).toBeVisible()
  expect((await db.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.calculated_price_basis_acknowledgements WHERE product_id = $1', [id]))[0].n).toBe(1)
  await approve(page, 1)
  // Revision 2 (another markup, still below the basis): the acknowledgement and the approval no longer apply.
  await saveCalculatedDraft(page, id, { ...BELOW, markup: '1' }, 2)
  await expect(page.getByTestId('readiness-below-basis').getByRole('button', { name: 'Accuser réception du prix sous la base…' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approuver le prix calculé…' })).toHaveCount(0)
  expect((await db.activations(id)).length).toBe(0)
})
