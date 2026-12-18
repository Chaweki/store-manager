// Helpers of the V3 specs (e2e/v3), on top of the shared ones (e2e/native/support.ts).
//
// Fixture steps run OUTSIDE the application, as the superuser of this run's own disposable V3 database (the lane's
// comment on it names the run; the same check as support.ts's Db): expiring a session, closing and reopening the V3
// write gate, removing a photo file from the run's media folder, pausing and resuming the run's own container. The
// Manager itself only ever runs as djs_v3_manager. Nothing here can reach a persistent database.
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'

import { expect, type APIResponse, type BrowserContext, type Page } from '@playwright/test'
import { Client } from 'pg'

import { assertDisposableTestDatabase } from '../../src/cms/test-database'
import { lane, type Db } from '../native/support'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is missing: run the browser lane through npm run test:e2e`)
  return value
}

export const ownerCredentials = () => ({ email: required('DJS_OWNER_EMAIL'), password: required('DJS_OWNER_PASSWORD') })

/** A writable superuser connection to this run's V3 database, for fixture steps only. */
export async function fixtureConnection(): Promise<Client> {
  await assertDisposableTestDatabase()
  const client = new Client({ connectionString: required('DJS_V3_E2E_VERIFY_URI') })
  client.on('error', () => undefined)
  await client.connect()
  const comment = (await client.query<{ comment: string | null }>(
    'SELECT pg_catalog.shobj_description(d.oid, \'pg_database\') AS comment FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()')).rows[0]?.comment
  if (comment !== `djs-v3-e2e-run:${lane.run}`) {
    await client.end().catch(() => undefined)
    throw new Error('the fixture database is not this run\'s V3 database')
  }
  return client
}

/** The run's own container, paused or resumed (its run label is checked first). */
export function container(action: 'pause' | 'unpause'): void {
  const name = required('DJS_V3_E2E_CONTAINER')
  const label = spawnSync('docker', ['inspect', '--type', 'container', '--format', '{{index .Config.Labels "djs.v3-e2e-run"}}', name], { encoding: 'utf8', windowsHide: true })
  if (label.status !== 0 || label.stdout.trim() !== lane.run) throw new Error(`${name} is not this run's container`)
  const done = spawnSync('docker', [action, name], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  if (done.status !== 0) throw new Error(`docker ${action} failed`)
}

/** Removes one photo's file from the run's media folder (the row stays), to make a "missing file". */
export function removeMediaFile(filename: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) throw new Error('unexpected file name')
  rmSync(path.join(required('DJS_V3_E2E_MEDIA'), filename))
}

/** Signs a context in through the native route (no form), as the owner; returns the response. */
export async function apiSignIn(context: BrowserContext, password = ownerCredentials().password): Promise<APIResponse> {
  return context.request.post(`${lane.managerOrigin}/manager/api/auth/login`, { headers: { origin: lane.managerOrigin }, data: { email: ownerCredentials().email, password } })
}

/** An owner API call from a context, with the trusted origin. */
export async function apiPost(context: BrowserContext, route: string, data: unknown): Promise<APIResponse> {
  return context.request.post(`${lane.managerOrigin}${route}`, { headers: { origin: lane.managerOrigin }, data })
}

/** Asserts that a page opened in this context is sent to the login page (no live session), as spec 01 does. */
export async function expectSentToLogin(page: Page, label: string, path = '/manager'): Promise<void> {
  await page.goto(path)
  await expect(page, label).toHaveURL(/\/manager\/login(\?.*)?$/)
}

/** The owner's session rows (ids only, newest first). */
export async function sessionIds(db: Db): Promise<string[]> {
  return (await db.rows<{ id: string }>(`SELECT s.id FROM public.users_sessions s JOIN public.users u ON u.id = s._parent_id WHERE u.email = $1 ORDER BY s.created_at DESC, s.id`, [ownerCredentials().email])).map((row) => row.id)
}

/** The open dialog: the Manager's confirmations use role="dialog" or role="alertdialog". */
export const openDialog = (page: Page) => page.getByRole('dialog').or(page.getByRole('alertdialog'))

/** Waits for a status or alert text on the page (the Manager announces outcomes in live regions). */
export async function announced(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.locator('[role=status], [role=alert]').filter({ hasText: text }).first()).toBeVisible()
}
