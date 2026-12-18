import { expect, test, type Page } from '@playwright/test'

import { annotateTopology, completeDraft, createDraft, Db, demoTexts, FRENCH, lane, signIn } from './support'

// The store-currency change through the Manager: on a store with no price it succeeds, and once a price exists it is
// refused with the page's refusal text and changes nothing.
//
// This file runs first (00-): the lane's fresh store holds no priced record yet. The first test puts the lane's
// currency back, so the specs after it see the currency the lane was started with. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

const other = lane.currency === 'EUR' ? 'USD' : 'EUR'
const names: Record<string, string> = { EUR: 'Euro', USD: 'Dollar américain' }

async function openCurrency(page: Page) {
  await page.goto('/manager/currency')
  await expect(page.getByRole('heading', { level: 1, name: 'Devise de la boutique' })).toBeVisible()
}

/** Chooses `currency` and confirms; the caller states what the page must answer. */
async function change(page: Page, from: string, to: string) {
  await page.locator('#store-currency').selectOption(to)
  await page.getByRole('button', { name: 'Modifier la devise…' }).click()
  const dialog = page.getByRole('dialog', { name: `Passer de ${from} à ${to} ?` })
  await dialog.getByRole('button', { name: 'Confirmer' }).click()
}

test('changes the currency of a store without any price, and back', async ({ page }) => {
  expect(await db.storeCurrency(), 'the lane started this store in its currency').toBe(lane.currency)
  await signIn(page)
  await openCurrency(page)
  await expect(page.getByText('Le changement est bloqué si un produit ou une version conservée possède un prix.')).toBeVisible()

  await change(page, lane.currency, other)
  await expect(page.getByRole('status').filter({ hasText: 'Devise enregistrée.' })).toBeVisible()
  await expect(page.locator('#currency-current + p strong')).toHaveText(`${other} · ${names[other]}`)
  expect(await db.storeCurrency(), 'the database holds the new currency').toBe(other)

  await openCurrency(page)
  await change(page, other, lane.currency)
  await expect(page.getByRole('status').filter({ hasText: 'Devise enregistrée.' })).toBeVisible()
  expect(await db.storeCurrency(), 'the lane currency is back').toBe(lane.currency)
})

test('refuses a change once a price exists, with the refusal text, and changes nothing', async ({ page, context }) => {
  await signIn(page)
  // This page still shows the unlocked state when the price appears in another tab.
  await openCurrency(page)
  await expect(page.locator('#store-currency')).toBeEnabled()
  const otherTab = await context.newPage()
  const texts = demoTexts('currency-lock')
  const id = await createDraft(otherTab, texts)
  await completeDraft(otherTab, id, { photos: await db.freePhotos(1), price: '450,00' })
  await otherTab.close()

  await change(page, lane.currency, other)
  await expect(page.getByRole('status').filter({ hasText: 'Changement refusé : des prix ou leurs versions conservées existent. Aucun prix n’a été converti.' })).toBeVisible()
  expect(await db.storeCurrency(), 'nothing changed').toBe(lane.currency)

  // A fresh page shows the lock, and the route itself refuses (409 'Currency change refused').
  await openCurrency(page)
  await expect(page.locator('#store-currency')).toBeDisabled()
  await expect(page.getByText('Changement bloqué : un produit ou une version conservée possède un prix.')).toBeVisible()
  const answer = await page.evaluate(async (currency) => {
    const response = await fetch('/manager/api/store-currency', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currency }) })
    return { status: response.status, body: await response.json() as unknown }
  }, other)
  expect(answer).toEqual({ status: 409, body: { error: 'Currency change refused' } })
  expect(await db.storeCurrency()).toBe(lane.currency)
})
