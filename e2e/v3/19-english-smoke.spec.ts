import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, demoTexts, fillTexts, signIn } from '../native/support'

// The Manager in its default language, English: a context with no preference cookie at all (the other specs choose
// French explicitly). Sign-in, the dashboard, the product list, a new piece and its editor, and the settings, each in
// English, left to right, with the document's language. The draft this spec saves stays private.

test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** The page is in English: the document's language and direction, and the Manager's own language attribute. */
async function inEnglish(page: Page, label: string): Promise<void> {
  const html = page.locator('html')
  await expect(html, `${label}: lang`).toHaveAttribute('lang', 'en')
  await expect(html, `${label}: dir`).toHaveAttribute('dir', 'ltr')
  await expect(html, `${label}: the Manager's language`).toHaveAttribute('data-manager-language', 'en')
}

test('the Manager in English by default: sign-in, dashboard, products, a new piece and its editor, settings', async ({ page }) => {
  test.setTimeout(300_000)
  expect(await page.context().cookies(), 'no preference cookie: the default applies').toEqual([])

  // Sign-in.
  await page.goto('/manager/login')
  await inEnglish(page, 'login')
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
  await expect(page.getByLabel('Email address')).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  await signIn(page)

  // The product list (where sign-in lands) and the navigation.
  await inEnglish(page, 'products')
  await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible()
  // The sidebar (an aside named « Manager navigation »), as support.ts's signOut finds it.
  const navigation = page.getByRole('complementary', { name: 'Manager navigation' })
  await expect(navigation).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Dashboard' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Products' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Photo library' })).toBeVisible()

  // The dashboard.
  await navigation.getByRole('link', { name: 'Dashboard' }).click()
  await expect(page).toHaveURL(/\/manager\/dashboard$/)
  await inEnglish(page, 'dashboard')
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()

  // A new piece: its first step, its texts, its creation.
  const texts = demoTexts('english-smoke')
  await page.goto('/manager/new')
  await inEnglish(page, 'new piece')
  await expect(page.getByRole('heading', { level: 1, name: 'New piece' })).toBeVisible()
  const proceed = page.getByRole('button', { name: /^Continue/ })
  await expect(proceed).toBeEnabled()
  await proceed.click()
  await expect(page.getByRole('heading', { name: 'Piece texts' })).toBeVisible()
  await fillTexts(page, texts)
  await page.getByRole('button', { name: 'Save draft' }).first().click()
  await expect(page, 'the creation opens the review page of the new draft').toHaveURL(/\/manager\/\d+$/)
  const id = Number(new URL(page.url()).pathname.split('/')[2])
  await inEnglish(page, 'review page')
  await expect(page.getByRole('heading', { level: 1, name: texts.nameFr })).toBeVisible()

  // Its editor: an edit saved as a draft, confirmed in English.
  await page.goto(`/manager/${id}/edit`)
  await inEnglish(page, 'editor')
  await expect(page.getByRole('heading', { level: 1, name: /^Edit · / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Continue/ })).toBeEnabled()
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(page.getByRole('heading', { name: 'Piece texts' })).toBeVisible()
  await page.locator('[name=nameFr]').fill(`${texts.nameFr} edited`)
  await page.getByRole('button', { name: 'Save draft' }).first().click({ noWaitAfter: true })
  await expect(page.getByRole('status').getByText('Draft saved. The storefront doesn’t change until you publish.'), 'the save is confirmed in English').toBeVisible()
  // The editor writes its save time in the en-US clock in English (src/components/manager/ProductEditor.tsx); \s also
  // takes the narrow no-break space that recent ICU puts before AM/PM.
  await expect(page.getByText(/^Draft saved · \d{2}:\d{2}\s[AP]M$/), 'the save time, in the English clock').toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/manager/${id}/edit$`))

  // The settings, and the account section's language choice, English checked.
  await page.goto('/manager/settings')
  await inEnglish(page, 'settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  const sections = page.getByRole('navigation', { name: 'Settings sections' })
  await expect(sections.getByRole('link', { name: /Account and security/ })).toBeVisible()
  await sections.getByRole('link', { name: /Account and security/ }).click()
  await expect(page).toHaveURL(/\/manager\/settings\/compte$/)
  await inEnglish(page, 'account settings')
  const preferences = page.getByRole('region', { name: 'Language and appearance' })
  await expect(preferences).toBeVisible()
  await expect(preferences.getByRole('radio', { name: 'English' })).toBeChecked()
})

// The account settings' « Language and appearance » panel names the real default (DEFAULT_LANGUAGE 'en',
// src/components/manager/language.ts), never French.
test('the account settings name English as the default language', async ({ page }) => {
  await signIn(page)
  await page.goto('/manager/settings/compte')
  await inEnglish(page, 'account settings')
  const preferences = page.getByRole('region', { name: 'Language and appearance' })
  await expect(preferences).toBeVisible()
  await expect(preferences).not.toContainText('French by default')
  await expect(preferences).not.toContainText('starts in French')
  await expect(preferences).toContainText('English by default')
  await expect(preferences).toContainText('Another browser or device starts in English')
})
