import { expect, test } from '@playwright/test'

import { annotateTopology, anonymousContext, FRENCH, signIn, signOut, wrongSignIn } from './support'

// Owner sign-in and sign-out, in a real browser, on the Manager identity. The assertions are the Manager's own pages,
// not a particular sign-in endpoint. French interface.

test.use({ storageState: FRENCH })

test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

test('an anonymous visitor is sent to the login page; a wrong password is refused', async ({ page }) => {
  await page.goto('/manager')
  await expect(page).toHaveURL(/\/manager\/login$/)
  await wrongSignIn(page)
  await expect(page.getByRole('alert').filter({ hasText: 'Connexion refusée' }), 'a wrong password is refused as a refusal, not as an outage').toBeVisible()
  await expect(page).toHaveURL(/\/manager\/login$/)
})

test('the owner signs in, signs out, and the signed-out session no longer opens the Manager', async ({ page, browser }) => {
  await signIn(page)
  const cookies = await page.context().cookies()
  expect(cookies.some((cookie) => cookie.name === 'payload-token'), 'signing in sets a session cookie').toBe(true)
  await signOut(page)
  await page.goto('/manager')
  await expect(page).toHaveURL(/\/manager\/login$/)

  // The cookie the browser held before signing out is revoked on the server, not only forgotten by this browser.
  const replay = await anonymousContext(browser)
  try {
    await replay.addCookies(cookies)
    const replayed = await replay.newPage()
    await replayed.goto('/manager')
    await expect(replayed, 'a session cookie from before the sign-out is refused').toHaveURL(/\/manager\/login$/)
  } finally { await replay.close() }
})
