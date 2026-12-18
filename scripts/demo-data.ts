// `npm run demo:data`: fills the development store with fictional demonstration pieces through the Manager's own pages,
// driven by a headless Chromium (Playwright). Every write takes the path an owner's takes: the sign-in, the editor's
// validation, the draft nonce, the server's authorization and the database's own rules. Nothing is written to the
// database directly.
//
// - The Manager must already run on http://127.0.0.1:3430 (`npm run dev`, or the production build with `npm run start:manager`).
// - It signs in as the owner that `npm run setup` recorded in the data home; the password is read from that file and
//   never printed.
// - It stops before any change when one of its pieces already exists: run it once on a new store.
// - The photos are drawings rendered by scripts/demo-photos.ts; the texts, prices and references are fictional.
//
// What it leaves, for a visitor to explore: gold rates in the store currency, seven published pieces in two collections
// and three display windows, one piece whose price is calculated from a gold rate (approved, then activated), one piece
// with a second published version, one hidden piece and one private draft.
import { chromium, type Locator, type Page } from '@playwright/test'

import { V3Refusal, v3Home } from '../database/v3/credentials'
import { readDevSettings } from '../database/v3/local'
import { demoJpeg, type Drawing } from './demo-photos'

const BASE = 'http://127.0.0.1:3430'
const TIMEOUT = 60_000
const log = (line: string) => console.log(`demo:data: ${line}`)

type Piece = {
  readonly slug: string
  readonly nameFr: string
  readonly nameAr: string
  readonly descriptionFr: string
  readonly descriptionAr: string
  readonly altFr: string
  readonly altAr: string
  readonly drawing: Drawing
  readonly collection: 'Collection Signature' | 'Mariage'
  /** The display window, by its French title in the editor. */
  readonly scene: 'Nouveautés' | 'Bagues' | 'Colliers' | 'Bracelets'
  /** The fixed price as the owner types it in French. */
  readonly price: string
  readonly end: 'published' | 'hidden' | 'draft'
}

const NOTE_FR = 'Pièce fictive de démonstration : elle n’est pas à vendre.'
const NOTE_AR = 'قطعة خيالية للعرض فقط، وليست للبيع.'

const PIECES: readonly Piece[] = [
  {
    slug: 'bague-aube', nameFr: 'Bague Aube', nameAr: 'خاتم الفجر',
    descriptionFr: `Anneau en or jaune 18 carats et saphir taillé en octogone. ${NOTE_FR}`, descriptionAr: `خاتم من الذهب الأصفر عيار 18 مع ياقوت أزرق مثمّن. ${NOTE_AR}`,
    altFr: 'Dessin d’une bague en or jaune ornée d’un saphir bleu', altAr: 'رسم لخاتم من الذهب الأصفر بياقوت أزرق',
    drawing: { shape: 'ring', metal: 'yellow', gem: 'sapphire', backdrop: 0 }, collection: 'Collection Signature', scene: 'Nouveautés', price: '1290', end: 'published',
  },
  {
    slug: 'solitaire-givre', nameFr: 'Solitaire Givre', nameAr: 'سوليتير الصقيع',
    descriptionFr: `Solitaire en or blanc, pierre blanche sur trois griffes. ${NOTE_FR}`, descriptionAr: `خاتم سوليتير من الذهب الأبيض بحجر أبيض على ثلاثة مخالب. ${NOTE_AR}`,
    altFr: 'Dessin d’un solitaire en or blanc et pierre blanche', altAr: 'رسم لخاتم سوليتير من الذهب الأبيض بحجر أبيض',
    drawing: { shape: 'solitaire', metal: 'white', gem: 'clear', backdrop: 1 }, collection: 'Mariage', scene: 'Bagues', price: '2450', end: 'published',
  },
  {
    slug: 'alliance-ondine', nameFr: 'Alliance Ondine', nameAr: 'دبلة أوندين',
    descriptionFr: `Alliance pleine en or rose 18 carats, finition polie. ${NOTE_FR}`, descriptionAr: `دبلة من الذهب الوردي عيار 18 بلمسة لامعة. ${NOTE_AR}`,
    altFr: 'Dessin d’une alliance en or rose', altAr: 'رسم لدبلة من الذهب الوردي',
    drawing: { shape: 'band', metal: 'rose', gem: 'none', backdrop: 2 }, collection: 'Mariage', scene: 'Bagues', price: '890', end: 'published',
  },
  {
    slug: 'collier-rivage', nameFr: 'Collier Rivage', nameAr: 'قلادة الشاطئ',
    descriptionFr: `Pendentif en navette, émeraude sur or jaune, chaîne perlée. ${NOTE_FR}`, descriptionAr: `قلادة بدلّاية بيضاوية من الذهب الأصفر مع زمرد. ${NOTE_AR}`,
    altFr: 'Dessin d’un pendentif en or jaune et émeraude', altAr: 'رسم لدلّاية من الذهب الأصفر وزمرد',
    drawing: { shape: 'pendant', metal: 'yellow', gem: 'emerald', backdrop: 3 }, collection: 'Collection Signature', scene: 'Nouveautés', price: '1640', end: 'published',
  },
  {
    slug: 'sautoir-perle-de-lune', nameFr: 'Sautoir Perle de lune', nameAr: 'عقد لؤلؤ القمر',
    descriptionFr: `Rang de perles d’eau douce en dégradé, fermoir en or blanc. ${NOTE_FR}`, descriptionAr: `عقد من لآلئ المياه العذبة بأحجام متدرّجة. ${NOTE_AR}`,
    altFr: 'Dessin d’un rang de perles', altAr: 'رسم لعقد من اللؤلؤ',
    drawing: { shape: 'pearls', metal: 'white', gem: 'pearl', backdrop: 1 }, collection: 'Collection Signature', scene: 'Colliers', price: '760', end: 'published',
  },
  {
    slug: 'jonc-houle', nameFr: 'Jonc Houle', nameAr: 'سوار الموج',
    descriptionFr: `Jonc ouvert en or jaune 18 carats, 9 grammes. ${NOTE_FR}`, descriptionAr: `سوار مفتوح من الذهب الأصفر عيار 18، وزنه 9 غرامات. ${NOTE_AR}`,
    altFr: 'Dessin d’un jonc en or jaune', altAr: 'رسم لسوار من الذهب الأصفر',
    drawing: { shape: 'bangle', metal: 'yellow', gem: 'none', backdrop: 0 }, collection: 'Collection Signature', scene: 'Bracelets', price: '1980', end: 'published',
  },
  {
    slug: 'bracelet-ecume', nameFr: 'Bracelet Écume', nameAr: 'سوار الزبد',
    descriptionFr: `Chaîne fine en or rose, trois rubis en pampille. ${NOTE_FR}`, descriptionAr: `سلسلة رفيعة من الذهب الوردي بثلاث حبات ياقوت أحمر. ${NOTE_AR}`,
    altFr: 'Dessin d’une chaîne en or rose et rubis', altAr: 'رسم لسلسلة من الذهب الوردي وياقوت أحمر',
    drawing: { shape: 'chain', metal: 'rose', gem: 'ruby', backdrop: 2 }, collection: 'Mariage', scene: 'Bracelets', price: '640', end: 'published',
  },
  {
    slug: 'collier-nacre', nameFr: 'Collier Nacre', nameAr: 'قلادة الصدف',
    descriptionFr: `Pendentif saphir sur or blanc, retiré de la vitrine. ${NOTE_FR}`, descriptionAr: `دلّاية بياقوت أزرق على الذهب الأبيض، سُحبت من الواجهة. ${NOTE_AR}`,
    altFr: 'Dessin d’un pendentif en or blanc et saphir', altAr: 'رسم لدلّاية من الذهب الأبيض وياقوت أزرق',
    drawing: { shape: 'pendant', metal: 'white', gem: 'sapphire', backdrop: 1 }, collection: 'Collection Signature', scene: 'Colliers', price: '1150', end: 'hidden',
  },
  {
    slug: 'bague-corail', nameFr: 'Bague Corail', nameAr: 'خاتم المرجان',
    descriptionFr: `Brouillon : photo et prix à compléter. ${NOTE_FR}`, descriptionAr: `مسودة: الصورة والسعر لم يكتملا بعد. ${NOTE_AR}`,
    altFr: '', altAr: '',
    drawing: { shape: 'ring', metal: 'rose', gem: 'ruby', backdrop: 2 }, collection: 'Collection Signature', scene: 'Bagues', price: '', end: 'draft',
  },
]

/** Gold rates per gram in the store currency, typed as the owner types them in French. */
const GOLD_RATES: readonly { karat: string; perGram: string }[] = [{ karat: '18', perGram: '62,40' }, { karat: '22', perGram: '76,15' }]

function owner(): { email: string; password: string } {
  const settings = readDevSettings(v3Home())
  if (!settings) throw new V3Refusal('no development store: run `npm run setup` first')
  return { email: settings.DJS_OWNER_EMAIL, password: settings.DJS_OWNER_PASSWORD }
}

async function visible(locator: Locator): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout: TIMEOUT })
}

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/manager/login')
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Se connecter' }).click()
  await page.waitForURL(/\/manager$/, { timeout: TIMEOUT })
}

const next = (page: Page) => page.getByRole('button', { name: /^Continuer/ }).click()

async function createDraft(page: Page, piece: Piece): Promise<number> {
  await page.goto('/manager/new')
  await page.waitForLoadState('networkidle')
  await next(page)
  await page.locator('[name=slug]').fill(piece.slug)
  await page.locator('[name=nameFr]').fill(piece.nameFr)
  await page.locator('[name=nameAr]').fill(piece.nameAr)
  await page.locator('[name=descriptionFr]').fill(piece.descriptionFr)
  await page.locator('[name=descriptionAr]').fill(piece.descriptionAr)
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
  await page.waitForURL(/\/manager\/\d+$/, { timeout: TIMEOUT })
  return Number(new URL(page.url()).pathname.split('/')[2])
}

/** Opens the editor, uploads the drawing, describes it, then the collection, the window and the price; saves the draft. */
async function completeDraft(page: Page, id: number, piece: Piece): Promise<void> {
  await page.goto(`/manager/${id}/edit`)
  await page.waitForLoadState('networkidle')
  await page.locator('#product-photo').setInputFiles({ name: `${piece.slug}.jpg`, mimeType: 'image/jpeg', buffer: await demoJpeg(piece.drawing) })
  await visible(page.locator('.v2-photo-card').first())
  await page.waitForFunction(() => document.querySelectorAll('.v2-photo-card__progress, .v2-photo-card .v2-spin').length === 0, undefined, { timeout: TIMEOUT })
  if (await page.locator('.v2-photo-card--refused').count()) throw new Error(`the photo of ${piece.slug} was refused`)
  await page.locator('.v2-photo-card').first().locator('button.v2-photo-card__frame').click()
  await page.locator('input[name=altFr]').fill(piece.altFr)
  await page.locator('input[name=altAr]').fill(piece.altAr)
  await next(page)
  await visible(page.getByRole('heading', { name: 'Textes du bijou' }))
  await page.locator('select[name=collection]').selectOption({ label: piece.collection })
  await page.locator('select[name=scene]').selectOption({ label: piece.scene })
  await next(page)
  await visible(page.getByRole('heading', { name: 'Prix de vente', level: 2 }))
  await page.locator('input[name=price]').fill(piece.price)
  await next(page)
  await saveDraft(page)
}

async function saveDraft(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).first().click({ noWaitAfter: true })
  await visible(page.getByRole('status').getByText('Brouillon enregistré. La vitrine ne change pas avant la publication.'))
}

async function publish(page: Page, id: number, name: string): Promise<void> {
  await page.goto(`/manager/${id}`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Publier…', exact: true }).click()
  await page.getByRole('alertdialog', { name: `Publier « ${name} » ?` }).getByRole('button', { name: 'Publier maintenant' }).click()
  await visible(page.getByRole('status').getByText('Ce bijou est publié.'))
}

async function hide(page: Page, id: number, name: string): Promise<void> {
  await page.goto(`/manager/${id}`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Masquer', exact: true }).click()
  await page.getByRole('alertdialog', { name: `Masquer « ${name} » ?` }).getByRole('button', { name: 'Masquer le bijou' }).click()
  await visible(page.getByRole('status').getByText('Ce bijou est masqué : il repasse en brouillon.'))
}

/** A second published version: the description changes, the draft is saved and published again. */
async function revise(page: Page, id: number, piece: Piece, descriptionFr: string): Promise<void> {
  await page.goto(`/manager/${id}/edit`)
  await page.waitForLoadState('networkidle')
  await next(page)
  await visible(page.getByRole('heading', { name: 'Textes du bijou' }))
  await page.locator('[name=descriptionFr]').fill(descriptionFr)
  await saveDraft(page)
  await publish(page, id, piece.nameFr)
}

const dialog = (page: Page) => page.locator('dialog[open]').last()

async function addGoldRate(page: Page, karat: string, perGram: string, currency: string): Promise<void> {
  await page.goto('/manager/gold-rates')
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Ajouter un cours', exact: true }).first().click()
  const form = dialog(page)
  await form.getByLabel('Titre de l’or').selectOption(karat)
  await form.getByLabel('Monnaie du cours').selectOption(currency)
  await form.getByLabel('Cours par gramme').fill(perGram)
  await form.getByRole('button', { name: 'Enregistrer le cours' }).click()
  await visible(page.getByRole('status').getByText(new RegExp(`Cours de l’or ${karat} carats enregistré`)))
}

/**
 * The calculated price of a piece, through the calculated-price page: the gold priced in the store currency from the 18 k
 * rate, 9 g of gold, a making charge, cost plus a margin and a tax; then the making-charge review, the approval and the
 * activation, each confirmed with the owner's password. The calculated price replaces the fixed one; nothing is
 * published by these steps.
 */
async function calculatedPrice(page: Page, id: number, currency: string, password: string): Promise<void> {
  await page.goto(`/manager/${id}/calculated-price`)
  await page.waitForLoadState('networkidle')
  const form = page.locator('form.v2-calc__form')
  await form.getByRole('radio', { name: new RegExp(`^Prix de l’or saisi en ${currency}`) }).check()
  await form.getByLabel('Titre de l’or').selectOption('18')
  await form.getByRole('radio', { name: /Or 18 carats · cours n° \d+/ }).check()
  await form.getByLabel('Poids net d’or').fill('9')
  await form.getByLabel('Façon', { exact: true }).fill('180')
  await form.getByRole('radio', { name: 'Coût + marge' }).check()
  await form.getByLabel('Marge', { exact: true }).fill('35')
  await form.getByLabel('Mode', { exact: true }).selectOption('inclusive')
  await form.getByLabel('Taux de taxe').fill('20')
  await page.getByTestId('calc-save').click()
  await visible(page.getByRole('status').getByText(/Brouillon de prix calculé enregistré · Révision 1/))

  await page.getByRole('button', { name: /^(Examiner|Remplacer l’examen de) la façon…$/ }).click()
  let open = dialog(page)
  await open.getByRole('radio', { name: /Ne comprend aucun des frais détaillés/ }).check()
  await open.getByLabel('Pièce justificative (référence)').fill('Devis fictif DEMO-001')
  await open.getByLabel('Motif').fill('Façon de l’atelier, aucun frais détaillé en plus.')
  await open.getByRole('button', { name: 'Enregistrer l’examen' }).click()
  await visible(page.getByRole('status').getByText(/Examen de la façon enregistré pour la révision 1/))

  await page.getByRole('button', { name: 'Approuver le prix calculé…' }).click()
  open = dialog(page)
  await open.getByLabel('Juridiction déclarée (code pays ISO, ex. AE)').fill('FR')
  await open.getByRole('checkbox', { name: 'Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul' }).check()
  await open.getByLabel('Mot de passe', { exact: true }).fill(password)
  await open.getByRole('button', { name: 'Approuver sans publier' }).click()
  await visible(page.getByRole('status').getByText(/Prix calculé approuvé pour la révision 1/))

  await page.getByRole('button', { name: 'Activer le prix calculé…' }).click()
  open = dialog(page)
  await open.getByLabel('Mot de passe', { exact: true }).fill(password)
  await open.getByRole('button', { name: 'Activer sans publier' }).click()
  await visible(page.getByText(/Activé — non publié/).first())
}

async function storeCurrency(page: Page): Promise<string> {
  await page.goto('/manager/currency')
  await page.waitForLoadState('networkidle')
  const text = await page.locator('main').innerText()
  const code = /\b(EUR|USD|GBP|CHF|AED|SAR|MAD|QAR|KWD|BHD|OMR|EGP)\b/.exec(text)?.[1]
  if (!code) throw new Error('the store currency is not shown on /manager/currency')
  return code
}

/** The installed Chrome, as the browser tests use it (playwright.v3.config.ts), else Playwright's own Chromium. */
async function launch() {
  try { return await chromium.launch({ channel: 'chrome' }) } catch { return chromium.launch() }
}

async function main(): Promise<void> {
  const { email, password } = owner()
  const browser = await launch()
  try {
    const context = await browser.newContext({ baseURL: BASE, locale: 'fr-FR', timezoneId: 'Europe/Paris' })
    // The labels below are the interface's French source texts: the session works in French.
    await context.addCookies([{ name: 'djs_manager_language', value: 'fr', url: BASE }])
    const page = await context.newPage()
    page.setDefaultTimeout(TIMEOUT)
    await signIn(page, email, password)
    const list = await page.locator('main').innerText()
    const present = PIECES.filter((piece) => list.includes(piece.nameFr))
    if (present.length) throw new V3Refusal(`this store already holds demonstration pieces (${present.map((piece) => piece.nameFr).join(', ')}); nothing changed`)

    const currency = await storeCurrency(page)
    for (const rate of GOLD_RATES) {
      await addGoldRate(page, rate.karat, rate.perGram, currency)
      log(`gold rate ${rate.karat} k entered (${currency})`)
    }
    const ids = new Map<string, number>()
    for (const piece of PIECES) {
      const id = await createDraft(page, piece)
      ids.set(piece.slug, id)
      if (piece.end !== 'draft') {
        await completeDraft(page, id, piece)
        await publish(page, id, piece.nameFr)
        if (piece.end === 'hidden') await hide(page, id, piece.nameFr)
      }
      log(`${piece.nameFr}: ${piece.end}`)
    }
    const aube = PIECES[0]
    await revise(page, ids.get(aube.slug)!, aube, `Anneau en or jaune 18 carats et saphir taillé en octogone, monture affinée. ${NOTE_FR}`)
    log(`${aube.nameFr}: second version published`)
    await calculatedPrice(page, ids.get('jonc-houle')!, currency, password)
    log('Jonc Houle: calculated price approved and activated')
    await publish(page, ids.get('jonc-houle')!, 'Jonc Houle')
    log('done')
  } finally {
    await browser.close()
  }
}

main().catch((error: unknown) => {
  console.error(`demo:data: ${error instanceof V3Refusal ? error.message : error instanceof Error ? error.message.split('\n')[0] : 'failed'}`)
  process.exit(error instanceof V3Refusal ? 2 : 1)
})
