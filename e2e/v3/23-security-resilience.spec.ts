import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, anonymousContext, Db, FRENCH, lane, signIn } from '../native/support'
import { announced, apiPost, apiSignIn, container, fixtureConnection, expectSentToLogin, sessionIds } from './fixture'

// Security and resilience through the running Manager on V3: anonymous and forged requests, an expired
// session, the closed V3 write gate, and a database interruption during a protected write with its recovery. Fixture
// steps (expiring a session, closing the gate, pausing the run's container) run outside the application
// (e2e/v3/fixture.ts). The database checks are read only. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

const settingsRevision = async () => (await db.rows<{ revision: string }>('SELECT revision::text FROM public.store_settings ORDER BY id LIMIT 1'))[0].revision

async function openSettings(page: Page): Promise<void> {
  await page.goto('/manager/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Paramètres' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enregistrer' })).toBeEnabled()
}

test('anonymous and forged requests are refused; private pages send them to the login page', async ({ browser }) => {
  const visitor = await anonymousContext(browser)
  try {
    expect((await visitor.request.get(`${lane.managerOrigin}/manager/api/media`)).status()).toBe(401)
    expect((await apiPost(visitor, '/manager/api/store-settings', {})).status()).toBe(401)
    expect((await apiPost(visitor, '/manager/api/products', {})).status()).toBeGreaterThanOrEqual(400)
    await expectSentToLogin(await visitor.newPage(), 'anonymous', '/manager/settings')
  } finally { await visitor.close() }
  const forged = await anonymousContext(browser)
  try {
    await forged.addCookies([{ name: 'payload-token', value: 'x'.repeat(48), url: lane.managerOrigin }])
    expect((await forged.request.get(`${lane.managerOrigin}/manager/api/media`)).status()).toBe(401)
    await expectSentToLogin(await forged.newPage(), 'forged cookie')
  } finally { await forged.close() }
})

test('an expired session is refused by the Manager and its API', async ({ browser }) => {
  const context = await anonymousContext(browser)
  const fixture = await fixtureConnection()
  try {
    const before = await sessionIds(db)
    expect((await apiSignIn(context)).status()).toBe(200)
    const session = (await sessionIds(db)).find((id) => !before.includes(id))
    expect(session, 'the sign-in created a session row').toBeTruthy()
    expect((await context.request.get(`${lane.managerOrigin}/manager/api/media`)).status()).toBe(200)
    await fixture.query("UPDATE public.users_sessions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [session])
    expect((await context.request.get(`${lane.managerOrigin}/manager/api/media`)).status(), 'expired').toBe(401)
    await expectSentToLogin(await context.newPage(), 'expired session')
  } finally { await fixture.end(); await context.close() }
})

test('with the V3 write gate closed a save is refused and writes nothing; reopened, the same save succeeds', async ({ page }) => {
  test.setTimeout(240_000)
  await signIn(page)
  await openSettings(page)
  const fixture = await fixtureConnection()
  const before = await settingsRevision()
  const address = page.getByLabel('Adresse de demande')
  try {
    await fixture.query('UPDATE public.djs_v3_write_gate SET open = false, changed_at = clock_timestamp() WHERE id = 1')
    await address.fill(`gate-${lane.run}@example.invalid`)
    await page.getByRole('button', { name: 'Enregistrer' }).click()
    await announced(page, 'Enregistrement indisponible')
    expect(await settingsRevision(), 'nothing written while the gate is closed').toBe(before)
  } finally {
    await fixture.query('UPDATE public.djs_v3_write_gate SET open = true, changed_at = clock_timestamp() WHERE id = 1')
    await fixture.end()
  }
  await openSettings(page)
  await page.getByLabel('Adresse de demande').fill(`gate-${lane.run}@example.invalid`)
  await page.getByRole('button', { name: 'Enregistrer' }).click()
  await announced(page, 'Paramètres enregistrés')
  expect(Number(await settingsRevision())).toBe(Number(before) + 1)
})

test('a database interruption during a save answers a refusal (never a success) and writes nothing; once back, the Manager recovers', async ({ page }) => {
  test.setTimeout(300_000)
  await signIn(page)
  await openSettings(page)
  const before = await settingsRevision()
  const address = page.getByLabel('Adresse de demande')
  await address.fill(`outage-${lane.run}@example.invalid`)
  container('pause')
  try {
    // Past the pool's idle window (10 s), so the save needs a new connection, which times out (5 s).
    await page.waitForTimeout(12_000)
    await page.getByRole('button', { name: 'Enregistrer' }).click()
    await expect(page.locator('[role=status], [role=alert]').filter({ hasText: /Enregistrement indisponible|Enregistrement non confirmé/ }).first()).toBeVisible({ timeout: 90_000 })
    await expect(page.getByText('Paramètres enregistrés')).toHaveCount(0)
  } finally { container('unpause') }
  expect(await settingsRevision(), 'nothing written during the interruption').toBe(before)
  // Recovery: the same save, on the same running Manager, once the database is back.
  await openSettings(page)
  await page.getByLabel('Adresse de demande').fill(`outage-${lane.run}@example.invalid`)
  await page.getByRole('button', { name: 'Enregistrer' }).click()
  await announced(page, 'Paramètres enregistrés')
  expect(Number(await settingsRevision())).toBe(Number(before) + 1)
})
