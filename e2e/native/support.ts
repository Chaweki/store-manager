// Shared helpers of the browser lane (scripts/run-v3-e2e.ts, `npm run test:e2e`).
//
// Every write a spec makes goes through the Manager's UI in a real browser. The database connection here is the
// superuser of the run's disposable server and is used for read-only verification queries only: what the Manager
// stored, its receipts, the claim of a photo.
//
// The Manager's interface is English by default. Most specs assert the French texts (the source language of the
// interface): they choose French for their contexts with the cookie the Manager's own language switch writes
// (`test.use({ storageState: FRENCH })`, and `anonymousContext`, which carries French unless told otherwise).
import { existsSync } from 'node:fs'
import path from 'node:path'

import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { Client, type QueryResultRow } from 'pg'

import { LANGUAGE_COOKIE, type ManagerLanguage } from '../../src/components/manager/language'
import { THEME_COOKIE, type ManagerTheme } from '../../src/components/manager/theme'
import { assertDisposableTestDatabase } from '../../src/cms/test-database'

export type { ManagerLanguage, ManagerTheme }

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is missing: run the browser lane through npm run test:e2e`)
  return value
}

export type LibraryPhoto = { readonly id: number; readonly filename: string }

// The browser lane (scripts/run-v3-e2e.ts): the Manager as djs_v3_manager on a disposable V3 database; with
// --lane-storefront, the storefront identity too, as djs_v3_storefront (its origin is set).
if (required('DJS_NATIVE_E2E_TOPOLOGY') !== 'v3') throw new Error('DJS_NATIVE_E2E_TOPOLOGY must be v3: this repository has the V3 lane only')

export const lane = {
  run: required('DJS_NATIVE_E2E_RUN'),
  topology: 'v3' as const,
  managerOrigin: required('DJS_NATIVE_E2E_MANAGER_ORIGIN'),
  /** Empty without --lane-storefront, which starts no storefront: specs check `lane.storefront` first. */
  storefrontOrigin: process.env.DJS_NATIVE_E2E_STOREFRONT_ORIGIN ?? '',
  storefront: Boolean(process.env.DJS_NATIVE_E2E_STOREFRONT_ORIGIN),
  /** The local media folder the Manager stores photos in: the lane's own temporary one. */
  mediaDirectory: required('DJS_V3_E2E_MEDIA'),
  currency: required('DJS_NATIVE_E2E_CURRENCY') as 'EUR' | 'USD',
  library: JSON.parse(required('DJS_NATIVE_E2E_LIBRARY')) as LibraryPhoto[],
  /** The numbers of the definer files the lane's V3 profile applied (database/v3/profile/manifest.json). */
  definers: required('DJS_NATIVE_E2E_DEFINERS').split(','),
}

const owner = () => ({ email: required('DJS_OWNER_EMAIL'), password: required('DJS_OWNER_PASSWORD') })

let serial = 0
/** A slug-safe, run-unique, visibly fictional label: the demonstration prefix, the run, the label and a serial. */
export function demoSlug(label: string): string {
  serial += 1
  return `demo-${lane.run}-${label}-${serial}`
}

/** Read-only verification queries on the run's disposable database. */
export class Db {
  private constructor(private readonly client: Client) {}

  static async open(): Promise<Db> {
    // djs_test on this run's new server carries the disposable marker; the V3 database is on the same server and is
    // this run's when the lane's comment on it names the run.
    await assertDisposableTestDatabase()
    const verify = new URL(required('DJS_V3_E2E_VERIFY_URI'))
    const marked = new URL(required('DJS_DATABASE_URI'))
    if (verify.host !== marked.host || !['127.0.0.1', 'localhost'].includes(verify.hostname)) throw new Error('the V3 verification database is not on this run\'s disposable server')
    const client = new Client({ connectionString: verify.toString() })
    client.on('error', () => undefined)
    await client.connect()
    const comment = (await client.query<{ comment: string | null }>(
      'SELECT pg_catalog.shobj_description(d.oid, \'pg_database\') AS comment FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()')).rows[0]?.comment
    if (comment !== `djs-v3-e2e-run:${lane.run}`) {
      await client.end().catch(() => undefined)
      throw new Error('the verification database is not this run\'s V3 database')
    }
    await client.query('SET default_transaction_read_only = on')
    return new Db(client)
  }

  async rows<T extends QueryResultRow>(sql: string, values: unknown[] = []): Promise<T[]> {
    return (await this.client.query<T>(sql, values)).rows
  }

  async close(): Promise<void> { await this.client.end().catch(() => undefined) }

  /** The store currency the database holds. */
  async storeCurrency(): Promise<string> {
    return (await this.rows<{ currency: string }>('SELECT currency::text AS currency FROM public.store_currency ORDER BY id LIMIT 1'))[0].currency
  }

  /** The main row (what the storefront sells). */
  async main(productId: number) {
    return (await this.rows<{ status: string; slug: string; price_minor: string | null; currency: string | null; collection_id: number | null; scene_id: number | null; pricing_method: string | null; calculated_price_minor: string | null }>(
      `SELECT _status::text AS status, slug, price_minor::text, currency::text, collection_id, scene_id, pricing_method::text, calculated_price_minor::text
       FROM public.jewelry_products WHERE id = $1`, [productId]))[0]
  }

  /** The latest version (the Manager's draft), with its French and Arabic texts and its photos in order. */
  async latest(productId: number) {
    const version = (await this.rows<{ id: number; status: string; slug: string; price_minor: string | null; currency: string | null; pricing_method: string | null; collection_id: number | null; scene_id: number | null }>(
      `SELECT id, version__status::text AS status, version_slug AS slug, version_price_minor::text AS price_minor, version_currency::text AS currency,
        version_pricing_method::text AS pricing_method, version_collection_id AS collection_id, version_scene_id AS scene_id
       FROM public._jewelry_products_v WHERE parent_id = $1 AND latest ORDER BY id DESC LIMIT 1`, [productId]))[0]
    if (!version) return undefined
    const texts = await this.rows<{ locale: string; name: string | null; description: string | null }>(
      'SELECT _locale::text AS locale, version_name AS name, version_description AS description FROM public._jewelry_products_v_locales WHERE _parent_id = $1', [version.id])
    const photos = await this.rows<{ media: number; alt_fr: string | null; alt_ar: string | null }>(
      'SELECT media_id AS media, alt_fr, alt_ar FROM public._jewelry_products_v_version_images WHERE _parent_id = $1 ORDER BY _order, id', [version.id])
    const text = (locale: string) => texts.find((row) => row.locale === locale)
    return { ...version, nameFr: text('fr')?.name ?? null, nameAr: text('ar')?.name ?? null, descriptionFr: text('fr')?.description ?? null, photos }
  }

  /** Operation receipts of one kind for a product, committed at or after `since`. */
  async receipts(productId: number, kind: string, since: Date): Promise<number> {
    return (await this.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.djs_product_operation_receipts WHERE product_id = $1 AND operation_kind = $2 AND committed_at >= $3', [productId, kind, since]))[0].n
  }

  /** The creation receipt of a product (written by djs_create_bilingual_draft). */
  async creationReceipts(productId: number): Promise<number> {
    return (await this.rows<{ n: number }>('SELECT count(*)::int AS n FROM public.djs_creation_receipts WHERE product_id = $1', [productId]))[0].n
  }

  /** Photo rows whose stored file name starts with `prefix` (an upload may get a free variant of its name). */
  async mediaNamed(prefix: string) {
    return this.rows<{ id: number; filename: string; width: string | null; height: string | null; mime_type: string | null; owner: number | null }>(
      "SELECT id, filename, width::text, height::text, mime_type, owner_product_id AS owner FROM public.jewelry_media WHERE filename LIKE $1 || '%' ORDER BY id", [prefix])
  }

  /** The published collections, by id. */
  async publishedCollections(): Promise<{ id: number; name: string }[]> {
    return this.rows<{ id: number; name: string }>(`SELECT c.id, l.name FROM public.jewelry_collections c JOIN public.jewelry_collections_locales l ON l._parent_id = c.id AND l._locale = 'fr'
      WHERE c._status = 'published' ORDER BY c.id`)
  }

  /** The calculated-price activations of a product, newest first. */
  async activations(productId: number) {
    return this.rows<{ id: number; amount_minor: string }>('SELECT id, amount_minor::text FROM public.calculated_price_activations WHERE product_id = $1 ORDER BY id DESC', [productId])
  }

  /**
   * The newest version of a product holding exactly these values (French name, price, photos), from the version rows.
   * Every step change of the editor saves (autosave), so a price alone no longer names the version a save left.
   */
  async versionWith(productId: number, match: { nameFr?: string; priceMinor?: string; photos?: readonly number[] }): Promise<number | undefined> {
    const versions = await this.rows<{ id: number; name_fr: string | null; price_minor: string | null; photos: number[] | null }>(
      `SELECT v.id, (SELECT l.version_name FROM public._jewelry_products_v_locales l WHERE l._parent_id = v.id AND l._locale = 'fr') AS name_fr,
        v.version_price_minor::text AS price_minor,
        (SELECT array_agg(i.media_id ORDER BY i._order, i.id) FROM public._jewelry_products_v_version_images i WHERE i._parent_id = v.id) AS photos
       FROM public._jewelry_products_v v WHERE v.parent_id = $1 AND NOT v.latest ORDER BY v.id DESC`, [productId])
    return versions.find((version) => (match.nameFr === undefined || version.name_fr === match.nameFr) && (match.priceMinor === undefined || version.price_minor === match.priceMinor)
      && (match.photos === undefined || JSON.stringify(version.photos ?? []) === JSON.stringify(match.photos)))?.id
  }

  async mediaOwner(mediaId: number): Promise<number | null> {
    return (await this.rows<{ owner: number | null }>('SELECT owner_product_id AS owner FROM public.jewelry_media WHERE id = $1', [mediaId]))[0]?.owner ?? null
  }

  /**
   * A collection's status (its main row) and its names as the Manager shows them: those of its latest version. A draft
   * save writes a version only, never the main row; a publication copies the merged document to the main row and to a
   * new version, so both agree once published.
   */
  async collection(id: number) {
    const main = (await this.rows<{ status: string; stable_id: string }>('SELECT _status::text AS status, stable_id FROM public.jewelry_collections WHERE id = $1', [id]))[0]
    if (!main) return undefined
    const names = await this.rows<{ locale: string; name: string }>(`SELECT l._locale::text AS locale, l.version_name AS name FROM public._jewelry_collections_v_locales l
      WHERE l._parent_id = (SELECT v.id FROM public._jewelry_collections_v v WHERE v.parent_id = $1 AND v.latest ORDER BY v.updated_at DESC, v.id DESC LIMIT 1)`, [id])
    return { ...main, nameFr: names.find((row) => row.locale === 'fr')?.name, nameAr: names.find((row) => row.locale === 'ar')?.name }
  }

  /**
   * Library photos of this run that no product row or version uses and no product claims, and whose file is still in
   * the run's media folder: e2e/v3/21 removes one photo's file on purpose (its row stays free), and the Manager rightly
   * refuses a save that names it.
   */
  async freePhotos(count: number): Promise<LibraryPhoto[]> {
    const ids = lane.library.map((photo) => photo.id)
    const free = await this.rows<{ id: number }>(`SELECT m.id FROM public.jewelry_media m WHERE m.id = ANY($1::int[]) AND m.owner_product_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.jewelry_products_images i WHERE i.media_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM public._jewelry_products_v_version_images v WHERE v.media_id = m.id) ORDER BY m.id`, [ids])
    const chosen = free.map((row) => lane.library.find((photo) => photo.id === row.id)!)
      .filter((photo) => existsSync(path.join(lane.mediaDirectory, photo.filename))).slice(0, count)
    if (chosen.length < count) throw new Error(`only ${chosen.length} free library photo(s) with their file remain; the lane seeds ${lane.library.length}`)
    return chosen
  }
}

/** Which identities ran, on every test's report. */
export function annotateTopology(info: { annotations: { type: string; description?: string }[] }): void {
  info.annotations.push({ type: 'topology', description: `Manager as djs_v3_manager (DJS_DATABASE_AUTHORITY=v3), ${lane.storefront ? 'storefront as djs_v3_storefront (npm start)' : 'no storefront'}` })
}

/** Why a storefront step does not run on the lane without --lane-storefront, which starts no storefront identity. */
export const NO_STOREFRONT = 'lane without --lane-storefront: no storefront identity runs; the storefront step is not run (the integrated mode runs it)'

// ---- The Manager's preferences: language and theme ----

type Preferences = { language?: ManagerLanguage; theme?: ManagerTheme }

/**
 * The language and theme cookies exactly as the Manager's own switches write them (src/components/manager/language.ts
 * and theme.ts): host-only on the Manager's host, Path=/manager, SameSite=Lax, one year. The same name, host and path
 * replace the application's cookie when it writes one later, instead of adding a second cookie beside it: a cookie
 * with Path=/ would be sent after the application's own and win, as the server keeps the last value of a name.
 */
export function preferenceCookies(preferences: Preferences) {
  const domain = new URL(lane.managerOrigin).hostname
  const expires = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60
  const cookie = (name: string, value: string) => ({ name, value, domain, path: '/manager', expires, httpOnly: false, secure: false, sameSite: 'Lax' as const })
  return [
    ...(preferences.language ? [cookie(LANGUAGE_COOKIE, preferences.language)] : []),
    ...(preferences.theme ? [cookie(THEME_COOKIE, preferences.theme)] : []),
  ]
}

/** A storage state holding these preferences, for `test.use({ storageState: managerPreferences(…) })`. */
export function managerPreferences(preferences: Preferences) {
  return { cookies: preferenceCookies(preferences), origins: [] }
}

/** The French interface, for the specs that assert the French texts: `test.use({ storageState: FRENCH })`. */
export const FRENCH = managerPreferences({ language: 'fr' })

/** Chooses the language and/or theme in a context; the next page load renders with them. */
export async function choosePreferences(context: BrowserContext, preferences: Preferences): Promise<void> {
  await context.addCookies(preferenceCookies(preferences))
}

/** The language the current Manager page renders in (the layout sets it on <html>). */
export async function pageLanguage(page: Page): Promise<ManagerLanguage> {
  const language = await page.locator('html').getAttribute('data-manager-language')
  if (language !== 'en' && language !== 'fr' && language !== 'ar') throw new Error(`the page names no Manager language (${String(language)})`)
  return language
}

// ---- Authentication ----

/** The login and shell texts the sign-in helpers use, in each interface language (from the Manager's catalogues). */
const SHELL_TEXT: Readonly<Record<ManagerLanguage, { submit: string; email: string; password: string; products: string; navigation: string; signOut: string }>> = {
  en: { submit: 'Sign in', email: 'Email address', password: 'Password', products: 'Products', navigation: 'Manager navigation', signOut: 'Sign out' },
  fr: { submit: 'Se connecter', email: 'Adresse e-mail', password: 'Mot de passe', products: 'Produits', navigation: 'Navigation du gestionnaire', signOut: 'Se déconnecter' },
  ar: { submit: 'تسجيل الدخول', email: 'البريد الإلكتروني', password: 'كلمة المرور', products: 'المنتجات', navigation: 'تنقل المدير', signOut: 'تسجيل الخروج' },
}

async function shellText(page: Page) {
  return SHELL_TEXT[await pageLanguage(page)]
}

/**
 * Signs in through the login form, in whatever language the context chose, and waits for the Manager itself (the
 * product list), not for a particular endpoint.
 */
export async function signIn(page: Page): Promise<void> {
  const { email, password } = owner()
  await page.goto('/manager/login')
  const text = await shellText(page)
  await expect(page.getByRole('button', { name: text.submit })).toBeEnabled()
  await page.getByLabel(text.email).fill(email)
  await page.getByLabel(text.password, { exact: true }).fill(password)
  await page.getByRole('button', { name: text.submit }).click()
  await expect(page, 'the owner reaches the Manager after signing in').toHaveURL(/\/manager$/)
  await expect(page.getByRole('heading', { level: 1, name: text.products })).toBeVisible()
}

export async function wrongSignIn(page: Page): Promise<void> {
  await page.goto('/manager/login')
  const text = await shellText(page)
  await expect(page.getByRole('button', { name: text.submit })).toBeEnabled()
  await page.getByLabel(text.email).fill(owner().email)
  await page.getByLabel(text.password, { exact: true }).fill(`not-the-password-${lane.run}`)
  await page.getByRole('button', { name: text.submit }).click()
}

export async function signOut(page: Page): Promise<void> {
  const text = await shellText(page)
  await page.getByRole('complementary', { name: text.navigation }).getByRole('button', { name: text.signOut }).click()
  await expect(page, 'signing out lands on the login page').toHaveURL(/\/manager\/login$/)
}

/**
 * A context of a visitor who never signed in, on either origin. It carries the Manager language the specs assert
 * (French unless told otherwise; `null` for none, which leaves the English default), set the way the application
 * stores it.
 */
export async function anonymousContext(browser: Browser, baseURL = lane.managerOrigin, language: ManagerLanguage | null = 'fr'): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL })
  if (language) await choosePreferences(context, { language })
  return context
}

// ---- Products, through the Manager's UI (French interface) ----

export type DraftTexts = { slug: string; nameFr: string; nameAr: string; descriptionFr: string; descriptionAr: string }

export function demoTexts(label: string): DraftTexts {
  const slug = demoSlug(label)
  return {
    slug,
    nameFr: `Bague fictive DEMO ${lane.run} ${label}`,
    nameAr: `خاتم خيالي ${label}`,
    descriptionFr: 'Pièce fictive de démonstration, aucune vente réelle.',
    descriptionAr: 'قطعة خيالية للعرض فقط.',
  }
}

/** Opens /manager/new (the four-step editor) once its controls are ready, on the Photos step. */
export async function openNewProduct(page: Page): Promise<void> {
  await page.goto('/manager/new')
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau bijou' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Continuer/ })).toBeEnabled()
}

/** Types the texts of the Détails step: the reference first, so the French name does not propose another. */
export async function fillTexts(page: Page, texts: DraftTexts): Promise<void> {
  await page.locator('[name=slug]').fill(texts.slug)
  await page.locator('[name=nameFr]').fill(texts.nameFr)
  await page.locator('[name=nameAr]').fill(texts.nameAr)
  await page.locator('[name=descriptionFr]').fill(texts.descriptionFr)
  await page.locator('[name=descriptionAr]').fill(texts.descriptionAr)
}

/** Creates a private bilingual draft from its texts on /manager/new; returns its id (its review page opens). */
export async function createDraft(page: Page, texts: DraftTexts): Promise<number> {
  await openNewProduct(page)
  await next(page)
  await fillTexts(page, texts)
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).click()
  await expect(page, 'the creation opens the review page of the new draft').toHaveURL(/\/manager\/\d+$/)
  return Number(new URL(page.url()).pathname.split('/')[2])
}

export async function openEditor(page: Page, id: number): Promise<void> {
  await page.goto(`/manager/${id}/edit`)
  await expect(page.getByRole('heading', { level: 1, name: /^Modifier · / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Continuer/ })).toBeEnabled()
}

const cards = (page: Page) => page.locator('.v2-photo-card')

/** Adds library photos through the picker (search by file name), in the given order. */
export async function addLibraryPhotos(page: Page, photos: readonly LibraryPhoto[]): Promise<void> {
  const before = await cards(page).count()
  await page.getByRole('button', { name: 'Choisir dans la photothèque' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choisir dans la photothèque' })
  for (const photo of photos) {
    await dialog.getByLabel('Rechercher une photo').fill(photo.filename)
    await dialog.getByRole('checkbox', { name: photo.filename }).check()
  }
  await dialog.getByRole('button', { name: `Ajouter la sélection (${photos.length})` }).click()
  await expect(cards(page)).toHaveCount(before + photos.length)
}

/** Selects the photo at `position` (0-based) and types its two descriptions. */
export async function describePhoto(page: Page, position: number, altFr: string, altAr: string): Promise<void> {
  await cards(page).nth(position).locator('button.v2-photo-card__frame').click()
  await page.locator('input[name=altFr]').fill(altFr)
  await page.locator('input[name=altAr]').fill(altAr)
}

export async function selectPhoto(page: Page, position: number): Promise<void> {
  await cards(page).nth(position).locator('button.v2-photo-card__frame').click()
}

export const photoNames = (page: Page) => cards(page).locator('.v2-photo__name')

/** The Photo step → the texts step: collection and scene (« Nouveautés » unless named). Throws clearly when the editor offers none. */
export async function chooseCollectionAndScene(page: Page, collectionLabel?: string, sceneLabel = 'Nouveautés'): Promise<void> {
  const collection = page.locator('select[name=collection]')
  const offered = await collection.locator('option').evaluateAll((options) => options.map((option) => ({ value: (option as HTMLOptionElement).value, label: option.textContent ?? '' })).filter((option) => option.value))
  expect(offered.length, 'the editor offers at least one published collection').toBeGreaterThan(0)
  await collection.selectOption(collectionLabel ? { label: collectionLabel } : { value: offered[0].value })
  const scene = page.locator('select[name=scene]')
  const scenes = await scene.locator('option').evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter(Boolean))
  expect(scenes.length, 'the editor offers the seeded scenes').toBeGreaterThan(0)
  await scene.selectOption({ label: sceneLabel })
}

export const next = (page: Page) => page.getByRole('button', { name: /^Continuer/ }).click()

/**
 * Saves an existing product's editor and waits for its confirmation. An edit stays in the editor
 * (ProductEditor.tsx: only a creation navigates): the saved toast, then the « Brouillon enregistré · HH:MM » status.
 */
export async function saveEditor(page: Page, id: number): Promise<void> {
  await page.getByRole('button', { name: 'Enregistrer le brouillon' }).first().click({ noWaitAfter: true })
  await expect(page.getByRole('status').getByText('Brouillon enregistré. La vitrine ne change pas avant la publication.'), 'the save is confirmed').toBeVisible()
  await expect(page.getByText(/^Brouillon enregistré · \d{2}:\d{2}$/)).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/manager/${id}/edit$`))
}

export type Completion = { photos: readonly LibraryPhoto[]; price: string; altPrefix?: string; scene?: string }

/**
 * Completes a draft for publication in the editor: library photos with both
 * descriptions, the first published collection, the scene « Nouveautés » and a
 * fixed price typed as the owner types it (French format).
 */
export async function completeDraft(page: Page, id: number, completion: Completion): Promise<void> {
  await openEditor(page, id)
  await addLibraryPhotos(page, completion.photos)
  for (const [index] of completion.photos.entries()) await describePhoto(page, index, `${completion.altPrefix ?? 'Photo fictive'} ${index + 1}`, `صورة خيالية ${index + 1}`)
  await next(page)
  await expect(page.getByRole('heading', { name: 'Textes du bijou' })).toBeVisible()
  await chooseCollectionAndScene(page, undefined, completion.scene)
  await next(page)
  await expect(page.getByRole('heading', { name: 'Prix de vente', level: 2 })).toBeVisible()
  await page.locator('input[name=price]').fill(completion.price)
  await next(page)
  await saveEditor(page, id)
}

/** Restores one version, named by its id (« Restaurer la version N »), from the history page. */
export async function restoreById(page: Page, productId: number, version: number): Promise<void> {
  await page.goto(`/manager/${productId}/history`)
  await expect(page.getByRole('heading', { level: 1, name: /^Historique · / })).toBeVisible()
  await page.getByRole('button', { name: `Restaurer la version ${version}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Restaurer cette version en brouillon ?' })
  await dialog.getByRole('button', { name: 'Restaurer en brouillon' }).click()
  await expect(dialog).toHaveCount(0)
}

/** Publishes from the product page and waits for the confirmation. */
export async function publish(page: Page, id: number, name: string): Promise<void> {
  await page.goto(`/manager/${id}`)
  await page.getByRole('button', { name: 'Publier…', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: `Publier « ${name} » ?` })
  await dialog.getByRole('button', { name: 'Publier maintenant' }).click()
  await expect(page.getByRole('status').getByText('Ce bijou est publié.')).toBeVisible()
}

export async function hide(page: Page, id: number, name: string): Promise<void> {
  await page.goto(`/manager/${id}`)
  await page.getByRole('button', { name: 'Masquer', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: `Masquer « ${name} » ?` })
  await dialog.getByRole('button', { name: 'Masquer le bijou' }).click()
  await expect(page.getByRole('status').getByText('Ce bijou est masqué : il repasse en brouillon.')).toBeVisible()
}

// ---- The public catalogue ----

/** A piece's public page in the scene « Nouveautés » (the scene the helpers above choose): its canonical address. */
export const storefrontProduct = (slug: string, locale: 'fr' | 'ar' = 'fr') => `${lane.storefrontOrigin}/${locale}/vitrine/new-arrivals/bijou/${slug}`

/** The price on a piece's public page (src/app/[locale]/vitrine/[scene]/bijou/[slug]/page.tsx). */
export const piecePrice = (page: Page) => page.locator('.cat-piece__price')

/** A piece's card on a catalogue page (the home, a collection), found by its link to the piece's page. */
export const catalogueCard = (page: Page, slug: string, locale: 'fr' | 'ar' = 'fr') => page.locator(`a.cat-card__link[href="/${locale}/vitrine/new-arrivals/bijou/${slug}"]`)

/** French money as the application prints it (Intl fr-FR, narrow spaces as no-break spaces). */
export function frenchMoney(whole: string, decimals: string | null, currency: string): RegExp {
  const space = '[\\s\\u00a0\\u202f]'
  const symbol = currency === 'EUR' ? '€' : currency === 'USD' ? '\\$US' : currency
  return new RegExp(`${whole.replace(/ /g, space)}${decimals ? `,${decimals}` : ''}${space}${symbol}`)
}
