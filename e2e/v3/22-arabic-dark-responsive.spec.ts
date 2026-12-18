import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

import { annotateTopology, choosePreferences, createDraft, demoTexts, lane, signIn, type ManagerLanguage, type ManagerTheme } from '../native/support'
import { apiSignIn, openDialog } from './fixture'

// The responsive and accessibility regression that spec 15 (French, light, five widths) leaves out, on
// V3: the Arabic interface (right to left) and the dark theme, at 390, 768 and 1440 px, the dark French interface and
// the default English interface at 390 and 1440 px, on the representative pages
// (login, dashboard, product list, product editor, calculated price, collections, settings, photo library): the
// language and direction of the page, its heading, no horizontal overflow, and axe (WCAG 2.0/2.1 A and AA, which
// includes colour contrast) at 390 and 1440; then, at 390 in Arabic, a dialog stays inside the viewport, Escape closes
// it and focus returns to its trigger, and keyboard focus is visible. Automated checks: they do not establish WCAG
// conformance on their own (manual checks are still needed).

const WIDTHS = [390, 768, 1440] as const
const AXE_WIDTHS = new Set<number>([390, 1440])
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
type Variant = { language: ManagerLanguage; theme: Exclude<ManagerTheme, 'system'>; widths: readonly number[] }
const VARIANTS: readonly Variant[] = [
  { language: 'ar', theme: 'light', widths: WIDTHS },
  { language: 'ar', theme: 'dark', widths: WIDTHS },
  { language: 'fr', theme: 'dark', widths: [390, 1440] },
  { language: 'en', theme: 'light', widths: [390, 1440] },
]

test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** The language and theme, chosen as the application stores them (the cookies its own switches write). */
async function choose(context: BrowserContext, variant: Pick<Variant, 'language' | 'theme'>): Promise<void> {
  await choosePreferences(context, { language: variant.language, theme: variant.theme })
}

async function axe(page: Page, label: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
  expect(violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`), `axe · ${label}`).toEqual([])
}

async function noOverflow(page: Page, label: string): Promise<void> {
  await page.evaluate(async () => { await document.fonts.ready })
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${label}: horizontal overflow`).toBeLessThanOrEqual(client + 1)
}

async function pageState(page: Page, variant: Variant, label: string): Promise<void> {
  const html = page.locator('html')
  await expect(html, `${label}: language`).toHaveAttribute('lang', variant.language)
  await expect(html, `${label}: direction`).toHaveAttribute('dir', variant.language === 'ar' ? 'rtl' : 'ltr')
  await expect(html, `${label}: theme`).toHaveAttribute('data-manager-theme', variant.theme)
  await expect(page.locator('h1').first(), `${label}: heading`).toBeVisible()
  await noOverflow(page, label)
}

let productId = 0

test('the login page and seven Manager pages in Arabic (light and dark), French (dark) and English (light): direction, heading, no overflow, axe', async ({ page, browser }) => {
  test.setTimeout(1_200_000)
  // The draft is created through the French interface (support.ts's helpers); each variant then chooses its own.
  await choose(page.context(), { language: 'fr', theme: 'light' })
  await signIn(page)
  productId = await createDraft(page, demoTexts(`rtl-${Date.now().toString(36)}`))
  const paths = ['/manager/dashboard', '/manager', `/manager/${productId}/edit`, `/manager/${productId}/calculated-price`, '/manager/collections', '/manager/settings', '/manager/photos']
  for (const variant of VARIANTS) {
    await choose(page.context(), variant)
    // The login page, for a visitor with the same choices.
    const visitor = await browser.newContext({ baseURL: lane.managerOrigin })
    try {
      await choose(visitor, variant)
      const login = await visitor.newPage()
      for (const width of variant.widths) {
        await login.setViewportSize({ width, height: 900 })
        await login.goto('/manager/login')
        const label = `/manager/login ${variant.language}/${variant.theme} at ${width}px`
        await pageState(login, variant, label)
        if (AXE_WIDTHS.has(width)) await axe(login, label)
      }
    } finally { await visitor.close() }
    for (const width of variant.widths) {
      await page.setViewportSize({ width, height: 900 })
      for (const path of paths) {
        await page.goto(path)
        const label = `${path} ${variant.language}/${variant.theme} at ${width}px`
        await pageState(page, variant, label)
        if (AXE_WIDTHS.has(width)) await axe(page, label)
      }
    }
  }
})

test('in Arabic at 390 px: a dialog stays inside the viewport, Escape closes it and focus returns to its trigger; keyboard focus is visible', async ({ page }) => {
  await choose(page.context(), { language: 'ar', theme: 'light' })
  await page.setViewportSize({ width: 390, height: 844 })
  // The form's labels are Arabic here; the native route signs this context in.
  expect((await apiSignIn(page.context())).status()).toBe(200)
  await page.goto('/manager/collections')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  // « Nouvelle collection », translated (src/components/manager/i18n/ar/shell.ts).
  const trigger = page.getByRole('main').getByRole('button', { name: 'مجموعة جديدة', exact: true })
  await expect(trigger).toBeVisible()
  // `next dev` compiles and hydrates the page after it renders: a key pressed before hydration is lost.
  await page.waitForLoadState('networkidle')
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = openDialog(page)
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  const box = await dialog.boundingBox()
  expect(box, 'the dialog has a box').toBeTruthy()
  expect(box!.x, 'inside the viewport (left)').toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width, 'inside the viewport (right)').toBeLessThanOrEqual(391)
  await expect(page.locator(':focus'), 'focus moves into the dialog').toBeVisible()
  expect(await dialog.evaluate((element) => element.contains(document.activeElement)), 'focus is inside the dialog').toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger, 'focus returns to the trigger').toBeFocused()
  // Keyboard focus is visible: the focused control draws an outline or a ring.
  await page.keyboard.press('Tab')
  const ring = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null
    if (!element || element === document.body) return 'none'
    const style = getComputedStyle(element)
    return style.outlineStyle !== 'none' && style.outlineWidth !== '0px' ? 'outline' : style.boxShadow !== 'none' ? 'box-shadow' : 'none'
  })
  expect(ring, 'a visible focus indicator').not.toBe('none')
})
