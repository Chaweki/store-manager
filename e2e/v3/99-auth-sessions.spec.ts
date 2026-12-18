import { randomBytes } from 'node:crypto'

import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, anonymousContext, Db, FRENCH, lane, signIn, signOut } from '../native/support'
import { announced, apiPost, apiSignIn, openDialog, ownerCredentials, expectSentToLogin, sessionIds } from './fixture'

// The authentication paths not yet driven on V3, through the running Manager: session isolation across browser
// contexts, re-authentication (which rotates the session), signing out the other sessions, and the password change (the
// current session stays, every other one ends; the old password is refused, the new one accepted). HTTP outcomes and
// the session rows are both checked. It runs last (99-) and gives the disposable owner its password back. Wrong
// passwords: one here, so the run stays under the account lock (5 attempts). French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

const media = (page: Page) => page.request.get(`${lane.managerOrigin}/manager/api/media`).then((response) => response.status())
const cookieOf = async (page: Page) => (await page.context().cookies(lane.managerOrigin)).find((cookie) => cookie.name === 'payload-token')?.value ?? ''

async function openAccount(page: Page): Promise<void> {
  await page.goto('/manager/settings/compte')
  await expect(page.getByRole('heading', { level: 1, name: 'Paramètres' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Changer le mot de passe' })).toBeEnabled()
}

test('sessions are isolated per context; re-authentication rotates the session; signing out the others ends them and keeps this one', async ({ page, browser }) => {
  test.setTimeout(240_000)
  await signIn(page)
  const other = await anonymousContext(browser)
  const third = await anonymousContext(browser)
  try {
    const otherPage = await other.newPage()
    expect((await apiSignIn(other)).status()).toBe(200)
    const thirdPage = await third.newPage()
    await signIn(thirdPage)
    // Signing out in one context ends that session only.
    await signOut(thirdPage)
    await expectSentToLogin(thirdPage, 'the signed-out context')
    expect(await media(otherPage), 'another context is not affected').toBe(200)
    expect(await media(page)).toBe(200)

    // Re-authentication (the approval and activation dialogs use it): a new session, the old cookie refused.
    const oldCookie = await cookieOf(page)
    const before = await sessionIds(db)
    expect((await apiPost(page.context(), '/manager/api/auth/reauth', { password: ownerCredentials().password })).status()).toBe(200)
    const after = await sessionIds(db)
    expect(await cookieOf(page), 'a new session cookie').not.toBe(oldCookie)
    expect(after.filter((id) => !before.includes(id)), 'one new session').toHaveLength(1)
    expect(after.length, 'the old session is gone').toBe(before.length)
    const replay = await anonymousContext(browser)
    try {
      await replay.addCookies([{ name: 'payload-token', value: oldCookie, url: lane.managerOrigin }])
      expect((await replay.request.get(`${lane.managerOrigin}/manager/api/media`)).status(), 'the rotated-out cookie').toBe(401)
    } finally { await replay.close() }
    expect(await media(page)).toBe(200)

    // Signing out the other sessions from Settings → Compte.
    await openAccount(page)
    await page.getByRole('button', { name: 'Déconnecter les autres sessions…' }).click()
    await openDialog(page).getByRole('button', { name: 'Déconnecter les autres sessions', exact: true }).click()
    await announced(page, /Autres sessions déconnectées|Aucune autre session/)
    expect(await media(otherPage), 'the other context is signed out').toBe(401)
    await expectSentToLogin(otherPage, 'the other context, signed out')
    expect(await media(page), 'this session stays').toBe(200)
    expect(await sessionIds(db), 'only this session remains').toHaveLength(1)
  } finally { await other.close(); await third.close() }
})

test('the password change keeps this session, ends the others, refuses the old password and accepts the new one', async ({ page, browser }) => {
  test.setTimeout(240_000)
  const original = ownerCredentials().password
  const replacement = `${randomBytes(12).toString('base64url')}Aa1!`
  await signIn(page)
  const other = await anonymousContext(browser)
  let changed = false
  try {
    expect((await apiSignIn(other)).status()).toBe(200)
    const otherPage = await other.newPage()
    await openAccount(page)
    // Too short: refused in the form, nothing sent.
    await page.getByLabel('Mot de passe actuel').fill(original)
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill('court')
    await page.getByLabel('Confirmer le nouveau mot de passe').fill('court')
    await page.getByRole('button', { name: 'Changer le mot de passe' }).click()
    await expect(page.getByLabel('Nouveau mot de passe', { exact: true })).toHaveAttribute('aria-invalid', 'true')
    // The change.
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(replacement)
    await page.getByLabel('Confirmer le nouveau mot de passe').fill(replacement)
    await page.getByRole('button', { name: 'Changer le mot de passe' }).click()
    await announced(page, 'Mot de passe modifié')
    changed = true
    expect(await media(page), 'this session stays').toBe(200)
    expect(await media(otherPage), 'the other session ended').toBe(401)
    expect(await sessionIds(db)).toHaveLength(1)
    // The old password is refused (one wrong attempt), the new one accepted.
    const fresh = await anonymousContext(browser)
    try {
      expect((await apiSignIn(fresh, original)).status(), 'the old password').toBe(401)
      expect((await apiSignIn(fresh, replacement)).status(), 'the new password').toBe(200)
    } finally { await fresh.close() }
  } finally {
    await other.close()
    // The disposable owner gets its password back, so the run's settings stay true.
    if (changed) expect((await apiPost(page.context(), '/manager/api/auth/password', { currentPassword: replacement, newPassword: original })).status()).toBe(200)
  }
})
