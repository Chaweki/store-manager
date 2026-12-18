import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'

import { annotateTopology, choosePreferences, createDraft, demoTexts, FRENCH, lane, signIn, type DraftTexts } from './support'

// The Manager's essential accessibility and responsive behaviour, in one spec: the login at five widths, its axe scans,
// field errors, show-password and touch target (no wrong password: five lock the account); every Manager page sends a
// visitor without a session to the login page; the login credentials never reach a URL, without JavaScript, on a
// scripted native submit (fictional values) and on the real sign-in; ten Manager pages at 320/390/768/1024/1440
// (heading, no horizontal overflow, the navigation of each breakpoint, axe and noindex at 1440 and 390, 44 px targets at
// 390, Arabic fields marked `lang="ar"` `dir="rtl"`, no owner password in any settings section) and the other price
// pages' axe; the shell's keyboard (skip link, account menu, a row's menu, the tablet drawer's focus trap) with axe while
// each is open, and the Plus sheet under reduced motion. It signs out nowhere and creates one draft. Axe: WCAG 2.0/2.1 A
// and AA tags. French interface.
//
// Not covered here (a known gap): touch emulation, forced colours, the focus-ring style, Chrome's CDP accessibility
// tree, the toast live region, the loading button, the fonts; widths 375, 430 and 1280 (1280: the list's badge, margins
// and "Modifié" column); the 44 px drawer and account buttons at 768, the dashboard rows' 44 px; the editor's later
// steps (Détails, Prix, Vérification) and error summary, the editor with photos and a selected photo's fields, the
// published product detail and its actions, the collection detail page, the version history page; the library's mobile
// preview; the filter disclosure by keyboard and axe with it open; the login's refusal and service-error alerts under
// axe; hydration and no-JavaScript states of the editor, detail and collection forms; lost saves beyond the creation
// (13-lost-response covers it) and the reload reconciliation; the leave-during-save and sign-out dialogs, failed
// sign-outs, Back after signing out, double-click guards; axe and focus inside feature dialogs (hide/publish,
// collections, photo picker, delete draft, gold-rate review, review, approval and activation); keyboard photo reorder,
// drag and drop, full-size downloads; the empty catalogue, list fault injection, long values, 7-digit prices, the
// deleted-collection filter, filtering through pagination; the sidebar's Tab order, breadcrumbs and history; settings
// values; re-authentication in a signed-in page (e2e/v3/20 and 99 cover it). A page whose data fails to load keeps its
// heading, so the heading check does not tell its error state from the loaded one.

test.use({ storageState: FRENCH })

const WIDTHS = [320, 390, 768, 1024, 1440] as const
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** Fails on any WCAG A/AA violation, naming each rule and its nodes. */
async function axe(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`), `axe · ${label}`).toEqual([])
}

/** No horizontal page scroll, once the fonts are in. */
async function noOverflow(page: Page, label: string): Promise<void> {
  await page.evaluate(async () => { await document.fonts.ready })
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${label}: horizontal overflow`).toBeLessThanOrEqual(client + 1)
}

/** A target of at least 44 × 44 px. */
async function min44(locator: Locator, label: string): Promise<void> {
  await expect(locator, label).toBeVisible()
  const box = await locator.boundingBox()
  expect(Math.round(Math.min(box?.width ?? 0, box?.height ?? 0)), `${label}: target size`).toBeGreaterThanOrEqual(44)
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true })

let draft: { id: number; texts: DraftTexts } | undefined
/** The spec's one draft, made by the first test that needs it, so that no test depends on another's order. */
async function ensureDraft(page: Page): Promise<{ id: number; texts: DraftTexts }> {
  if (!draft) {
    // A worker restarted after a failure starts demoSlug's counter again: the clock keeps the slug unique.
    const texts = demoTexts(`a11y-${Date.now().toString(36)}`)
    draft = { id: await createDraft(page, texts), texts }
  }
  return draft
}

test('login without signing in: five widths, axe idle and with field errors, show password, touch target; every Manager page sends a visitor to it', async ({ page }) => {
  const signIns: string[] = []
  page.on('request', (request) => { if (new URL(request.url()).pathname === '/manager/api/auth/login') signIns.push(request.method()) })
  await page.goto('/manager/login')
  await expect(heading(page, 'Connexion')).toBeVisible()
  const submit = page.getByRole('button', { name: 'Se connecter' })
  await expect(submit, 'the form is hydrated').toBeEnabled()
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    await noOverflow(page, `login at ${width}px`)
    if (width === 390) await min44(submit, 'login button at 390px')
    if (width === 390 || width === 1440) await axe(page, `login idle at ${width}px`)
  }
  // Client validation only: an empty form sends nothing; the messages are linked to their fields.
  const email = page.getByLabel('Adresse e-mail')
  const password = page.getByLabel('Mot de passe', { exact: true })
  await submit.click()
  await expect(email).toBeFocused()
  await expect(email).toHaveAttribute('aria-invalid', 'true')
  await expect(email).toHaveAccessibleDescription('Saisissez votre adresse e-mail.')
  await expect(password).toHaveAccessibleDescription('Saisissez votre mot de passe.')
  await axe(page, 'login field errors at 1440px')
  await page.setViewportSize({ width: 390, height: 844 })
  await axe(page, 'login field errors at 390px')
  // Show password: a native checkbox, reached by Tab and checked by Space; the typed value stays.
  await password.fill('mot-de-passe-fictif')
  await password.focus()
  await page.keyboard.press('Tab')
  const reveal = page.getByRole('checkbox', { name: 'Afficher le mot de passe' })
  await expect(reveal).toBeFocused()
  await page.keyboard.press('Space')
  await expect(reveal).toBeChecked()
  await expect(password).toHaveAttribute('type', 'text')
  await expect(password).toHaveValue('mot-de-passe-fictif')
  // Every Manager page sends a visitor without a session to the login page, with no shell (each page's own check).
  for (const path of ['/manager/new', '/manager/1', '/manager/1/edit', '/manager/collections', '/manager/photos', '/manager/pricing',
    '/manager/gold-rates', '/manager/exchange-rates', '/manager/price-rounding', '/manager/settings/compte', '/manager/dashboard']) {
    await page.goto(path)
    await expect(page, `${path} without a session`).toHaveURL(/\/manager\/login$/)
    await expect(page.getByRole('button', { name: 'Compte propriétaire' }), `${path}: no shell`).toHaveCount(0)
  }
  expect(signIns, 'nothing reached the sign-in route').toEqual([])
})

// The login keeps credentials out of every URL: without JavaScript, on a scripted native submit and on a real sign-in.
const probe = { email: 'url-probe@example.test', password: 'Probe-Password-In-Url-Check' }
const leaks = [probe.password, encodeURIComponent(probe.password), probe.email, encodeURIComponent(probe.email)]

function watchUrls(page: Page): string[] {
  const urls: string[] = []
  page.on('request', (request) => urls.push(request.url()))
  return urls
}

function expectNothingLeaked(page: Page, urls: readonly string[]): void {
  for (const url of urls) for (const part of leaks) expect(url.includes(part), `credentials in ${url}`).toBe(false)
  expect(new URL(page.url()).search, 'the current URL has no query').toBe('')
  expect(urls.filter((url) => new URL(url).pathname === '/manager/login' && new URL(url).search !== ''), 'a login URL with a query').toEqual([])
}

const loginForm = (page: Page) => ({ email: page.getByLabel('Adresse e-mail'), password: page.getByLabel('Mot de passe', { exact: true }), submit: page.getByRole('button', { name: 'Se connecter' }) })

test('login credentials stay out of URLs: without JavaScript nothing submits; a scripted native submit posts and keeps the values out of every URL', async ({ browser, page }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: lane.managerOrigin })
  await choosePreferences(context, { language: 'fr' })
  try {
    const noScript = await context.newPage()
    const urls = watchUrls(noScript)
    await noScript.goto('/manager/login')
    const form = loginForm(noScript)
    await form.email.fill(probe.email)
    await form.password.fill(probe.password)
    await form.password.press('Enter')
    await form.email.press('Enter')
    await form.submit.click({ force: true, noWaitAfter: true })
    await noScript.waitForTimeout(400)
    expectNothingLeaked(noScript, urls)
    await expect(noScript).toHaveURL(/\/manager\/login$/)
    await expect(form.submit).toBeDisabled()
    // Playwright's text matching skips <noscript>, whose content is rendered here.
    await expect(noScript.locator('.v2-login__unavailable')).toBeVisible()
    expect(await noScript.content()).toContain('La connexion a besoin de JavaScript : activez-le, puis rechargez la page.')
  } finally { await context.close() }

  // Scripts on, held before hydration, as an extension could submit: method="post" keeps the values in the body.
  const urls = watchUrls(page)
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/_next/static/chunks/**', async (route) => { await held; await route.continue().catch(() => undefined) })
  try {
    await page.goto('/manager/login', { waitUntil: 'commit' })
    await expect(heading(page, 'Connexion')).toBeVisible()
    const form = loginForm(page)
    await form.email.fill(probe.email)
    await form.password.fill(probe.password)
    const methods: string[] = []
    page.on('request', (request) => { if (request.isNavigationRequest() && new URL(request.url()).pathname === '/manager/login') methods.push(request.method()) })
    const answered = page.waitForResponse((response) => response.request().isNavigationRequest() && new URL(response.url()).pathname === '/manager/login')
    await page.evaluate(() => { document.querySelector<HTMLFormElement>('form.v2-login__form')!.submit() })
    const response = await answered
    expect(methods, 'the native submit is one POST').toEqual(['POST'])
    expectNothingLeaked(page, urls)
    expect((await response.text()).includes(probe.password), 'the answer does not echo the password').toBe(false)
  } finally { release() }
})

/** The navigation of each breakpoint on the product list: sidebar ≥ 1024, drawer button 768–1023, bottom bar < 768. */
async function navigationAt(page: Page, width: number): Promise<void> {
  const sidebar = page.getByRole('complementary', { name: 'Navigation du gestionnaire' })
  const mobile = page.getByRole('navigation', { name: 'Gestion mobile' })
  const menuButton = page.getByRole('button', { name: 'Ouvrir la navigation' })
  if (width < 768) {
    await expect(mobile.getByRole('link', { name: 'Produits' })).toHaveAttribute('aria-current', 'page')
    await expect(menuButton).toBeHidden()
    await expect(sidebar).toBeHidden()
  } else if (width < 1024) {
    await expect(menuButton).toBeVisible()
    await expect(mobile).toBeHidden()
    await expect(sidebar).toBeHidden()
  } else {
    await expect(sidebar.getByRole('navigation', { name: 'Gestion' }).getByRole('link', { name: 'Produits' })).toHaveAttribute('aria-current', 'page')
    await expect(menuButton).toBeHidden()
    await expect(mobile).toBeHidden()
  }
  await expect(page.getByRole('button', { name: 'Compte propriétaire' })).toBeVisible()
}

/** The main touch targets at 390 px. There is no touch emulation: the < 768 px layout sizes them. */
async function touchTargets(page: Page, path: string): Promise<void> {
  if (path === '/manager') {
    await min44(page.getByRole('button', { name: 'Compte propriétaire' }), 'account menu')
    const tabs = page.getByRole('navigation', { name: 'Gestion mobile' }).locator('.v2-tab')
    await expect(tabs, 'four destinations and Plus').toHaveCount(5)
    for (const [index, tab] of (await tabs.all()).entries()) await min44(tab, `bottom bar entry ${index + 1}`)
    await min44(page.getByRole('link', { name: 'Ajouter un bijou' }), 'add a jewel')
    await min44(page.getByRole('button', { name: /^Filtres · \d+$/ }), 'filters')
    await min44(page.locator('.v2-cards > li').first().getByRole('link'), 'first product card')
  }
  if (path === '/manager/new') await min44(page.getByRole('button', { name: 'Enregistrer le brouillon' }), 'save the draft')
}

test('ten Manager pages at five widths: heading, no overflow, navigation, axe and noindex, touch targets, no owner password; the other price pages', async ({ page }) => {
  test.setTimeout(360_000)
  const ownerPassword = process.env.DJS_OWNER_PASSWORD ?? ''
  expect(ownerPassword.length, 'the lane gives the owner password').toBeGreaterThan(0)
  const urls = watchUrls(page)
  await signIn(page)
  // A real sign-in: the credentials travel in the request body only. Booleans: a failure never prints them.
  expect(urls.some((url) => url.includes(ownerPassword) || url.includes(encodeURIComponent(ownerPassword))), 'a URL holds the owner password').toBe(false)
  expect(new URL(page.url()).search, 'no query after signing in').toBe('')
  const { id, texts } = await ensureDraft(page)
  const pages: readonly (readonly [string, string])[] = [
    ['/manager', 'Produits'], ['/manager/new', 'Nouveau bijou'], [`/manager/${id}`, texts.nameFr], [`/manager/${id}/edit`, `Modifier · ${texts.nameFr}`],
    ['/manager/collections', 'Collections'], ['/manager/photos', 'Photothèque'], ['/manager/pricing', 'Prix'], ['/manager/gold-rates', 'Cours de l’or'],
    ['/manager/settings/installation', 'Paramètres'], ['/manager/dashboard', 'Tableau de bord'],
  ]
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, name] of pages) {
      const response = await page.goto(path)
      await expect(heading(page, name), `${path} at ${width}px`).toBeVisible()
      await noOverflow(page, `${path} at ${width}px`)
      if (path === '/manager') await navigationAt(page, width)
      if (path === '/manager/settings/installation') {
        // Booleans only: a failure never prints the secret.
        expect((await response!.text()).includes(ownerPassword), 'the settings HTML holds no owner password').toBe(false)
        expect((await page.locator('body').innerText()).includes(ownerPassword), 'the settings page shows no owner password').toBe(false)
      }
      if (width === 390) await touchTargets(page, path)
      if (width === 390 || width === 1440) {
        await expect(page.locator('meta[name="robots"]').first(), `${path} stays out of search indexes`).toHaveAttribute('content', /noindex/)
        await axe(page, `${path} at ${width}px`)
      }
      if (path === '/manager/new' && width === 1440) {
        // Arabic fields are marked as Arabic, right to left (WCAG 3.1.2).
        for (const field of [page.locator('input[name="nameAr"]'), page.locator('textarea[name="descriptionAr"]')]) {
          await expect(field).toHaveAttribute('lang', 'ar')
          await expect(field).toHaveAttribute('dir', 'rtl')
        }
      }
    }
  }
  // The other four settings sections (the viewport is 1440 px now): none holds or shows the owner password.
  for (const section of ['boutique', 'identite', 'region', 'compte']) {
    const response = await page.goto(`/manager/settings/${section}`)
    await expect(heading(page, 'Paramètres'), `settings section ${section}`).toBeVisible()
    expect((await response!.text()).includes(ownerPassword), `the ${section} settings HTML holds no owner password`).toBe(false)
    expect((await page.locator('body').innerText()).includes(ownerPassword), `the ${section} settings page shows no owner password`).toBe(false)
  }
  // The other pages of « Prix et or » and the currency page, at 1440 px: heading, noindex and axe.
  for (const [path, name] of [['/manager/exchange-rates', 'Taux de change'], ['/manager/price-rounding', 'Arrondi des prix'], ['/manager/currency', 'Devise de la boutique']] as const) {
    await page.goto(path)
    await expect(heading(page, name), `${path} at 1440px`).toBeVisible()
    await noOverflow(page, `${path} at 1440px`)
    await expect(page.locator('meta[name="robots"]').first(), `${path} stays out of search indexes`).toHaveAttribute('content', /noindex/)
    await axe(page, `${path} at 1440px`)
  }
})

test('shell keyboard at 1440 and 768: skip link, account menu, a row menu, the navigation drawer (never signs out)', async ({ page }) => {
  await signIn(page)
  const { texts } = await ensureDraft(page)
  for (const width of [1440, 768]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/manager?q=${encodeURIComponent(texts.slug)}`)
    await expect(heading(page, 'Produits')).toBeVisible()
    // Skip link: the first Tab stop, shown on focus; Enter moves focus to the main region.
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Aller au contenu' })
    await expect(skip).toBeFocused()
    await expect(skip).toBeInViewport()
    await page.keyboard.press('Enter')
    await expect(page.locator('#manager-content')).toBeFocused()
    // Account menu: Enter opens it on its only item (sign-out, never activated); Escape returns to the trigger.
    const account = page.getByRole('button', { name: 'Compte propriétaire' })
    await expect(account).toHaveAttribute('aria-haspopup', 'menu')
    await account.focus()
    await page.keyboard.press('Enter')
    const accountMenu = page.getByRole('menu', { name: 'Compte propriétaire' })
    await expect(accountMenu.getByRole('menuitem', { name: 'Se déconnecter' })).toBeFocused()
    await expect(account).toHaveAttribute('aria-expanded', 'true')
    await axe(page, `account menu open at ${width}px`)
    await page.keyboard.press('Escape')
    await expect(accountMenu).toBeHidden()
    await expect(account).toBeFocused()
    await expect(account).toHaveAttribute('aria-expanded', 'false')
    if (width === 1440) {
      // A row's menu (the table, ≥ 1024 px): Enter opens on the first item, ArrowUp wraps to the last, Escape returns.
      const trigger = page.getByRole('button', { name: `Actions pour ${texts.nameFr}` })
      await expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
      await trigger.focus()
      await page.keyboard.press('Enter')
      const rowMenu = page.getByRole('menu', { name: `Actions pour ${texts.nameFr}` })
      await expect(rowMenu.getByRole('menuitem', { name: 'Voir la fiche' })).toBeFocused()
      await axe(page, 'row menu open at 1440px')
      await page.keyboard.press('ArrowUp')
      const remove = rowMenu.getByRole('menuitem', { name: /^Supprimer/ })
      await expect(remove).toBeFocused()
      await expect(remove).toHaveAttribute('aria-disabled', 'true')
      await page.keyboard.press('Escape')
      await expect(rowMenu).toBeHidden()
      await expect(trigger).toBeFocused()
    } else {
      // The tablet drawer: a modal dialog trapping focus both ways; Escape closes it and returns focus to its button.
      const menuButton = page.getByRole('button', { name: 'Ouvrir la navigation' })
      await menuButton.focus()
      await page.keyboard.press('Enter')
      const drawer = page.getByRole('dialog', { name: 'Navigation' })
      const close = drawer.getByRole('button', { name: 'Fermer la navigation' })
      await expect(drawer).toHaveAttribute('aria-modal', 'true')
      await expect(menuButton).toHaveAttribute('aria-expanded', 'true')
      await expect(close).toBeFocused()
      await expect(drawer.getByRole('navigation', { name: 'Gestion' }).getByRole('link', { name: 'Produits' })).toHaveAttribute('aria-current', 'page')
      await axe(page, 'navigation drawer open at 768px')
      await page.keyboard.press('Shift+Tab')
      await expect(drawer.getByRole('button', { name: 'Se déconnecter' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(close).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(menuButton).toBeFocused()
      await expect(menuButton).toHaveAttribute('aria-expanded', 'false')
    }
  }
})

test('the Plus sheet at 390: focus trap and return; it slides in only without reduced motion', async ({ page }) => {
  await signIn(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/manager')
  await expect(heading(page, 'Produits')).toBeVisible()
  const plus = page.getByRole('navigation', { name: 'Gestion mobile' }).getByRole('button', { name: 'Plus' })
  const sheet = page.getByRole('dialog', { name: 'Plus' })
  const close = sheet.getByRole('button', { name: 'Fermer' })
  await plus.focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toHaveAttribute('aria-modal', 'true')
  await expect(plus).toHaveAttribute('aria-expanded', 'true')
  await expect(close).toBeFocused()
  const entries = sheet.locator('.v2-nav-item')
  // The groups the bottom bar has no room for: « Prix et or » (four pages) and « Boutique » (the settings), then the
  // catalogue link and sign-out. (The homepage editor, the store preview and the « Promotions » placeholder were removed.)
  await expect(entries, 'five destinations, the catalogue link and sign-out').toHaveCount(7)
  await expect(entries).toHaveText([/Prix$/, /Cours de l’or$/, /Taux de change$/, /Arrondi des prix$/, /Paramètres$/, /Voir la vitrine$/, /Se déconnecter$/])
  for (const [index, entry] of (await entries.all()).entries()) await min44(entry, `Plus sheet entry ${index + 1}`)
  await axe(page, 'Plus sheet open at 390px')
  expect(await sheet.evaluate((element) => getComputedStyle(element).animationName), 'under reduced motion the sheet does not move').toBe('none')
  await page.keyboard.press('Shift+Tab')
  await expect(sheet.getByRole('button', { name: 'Se déconnecter' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(plus).toBeFocused()
  await expect(plus).toHaveAttribute('aria-expanded', 'false')

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.keyboard.press('Enter')
  await expect(close).toBeFocused()
  expect(await sheet.evaluate((element) => getComputedStyle(element).animationName), 'without the preference the sheet slides in').toBe('v2-sheet-in')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(plus).toBeFocused()
})
