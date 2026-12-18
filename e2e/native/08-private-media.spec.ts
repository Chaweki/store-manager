import { expect, test, type Page } from '@playwright/test'

import { anonymousContext, annotateTopology, completeDraft, createDraft, Db, demoTexts, FRENCH, lane, NO_STOREFRONT, publish, signIn } from './support'

// Private media authorization: the photo of a draft is served to the signed-in owner (the Manager's preview) and to
// nobody else, on either identity; once the product is published, the storefront serves it to anyone. A library photo no
// published product uses stays private. French interface.

test.use({ storageState: FRENCH })

let db: Db
test.beforeAll(async () => { db = await Db.open() })
test.afterAll(async () => { await db?.close() })
test.beforeEach(({ page }, info) => { void page; annotateTopology(info) })

/** Status and content type of a same-origin fetch made by the page itself (the browser's cookies and headers). */
async function fetchFrom(page: Page, url: string) {
  return page.evaluate(async (target) => {
    const response = await fetch(target, { credentials: 'same-origin', cache: 'no-store' })
    return { status: response.status, type: response.headers.get('content-type') ?? '' }
  }, url)
}

test('a draft photo reaches only the owner; a published photo reaches everyone', async ({ page, browser }) => {
  const texts = demoTexts('media')
  const [attached, unused] = await db.freePhotos(2)
  await signIn(page)
  const id = await createDraft(page, texts)
  await completeDraft(page, id, { photos: [attached], price: '640,00' })

  // The owner's preview of the draft's photo, from the Manager page.
  expect(await fetchFrom(page, `/jewelry-media/${attached.id}?preview=1`), 'the owner sees the draft photo').toEqual({ status: 200, type: 'image/jpeg' })

  const managerVisitor = await anonymousContext(browser, lane.managerOrigin)
  // Without --lane-storefront no storefront runs: its storefront checks are not run then (NO_STOREFRONT).
  const shopVisitor = lane.storefront ? await anonymousContext(browser, lane.storefrontOrigin) : null
  try {
    const onManager = await managerVisitor.newPage()
    await onManager.goto('/manager/login')
    const onShop = shopVisitor ? await shopVisitor.newPage() : null
    if (onShop) await onShop.goto('/fr')
    else test.info().annotations.push({ type: 'not run', description: NO_STOREFRONT })
    const checks: (readonly [string, Page, string])[] = [
      ['Manager preview', onManager, `/jewelry-media/${attached.id}?preview=1`],
      ['Manager public path', onManager, `/jewelry-media/${attached.id}`],
      ...(onShop ? [['storefront', onShop, `/jewelry-media/${attached.id}`] as const, ['storefront preview', onShop, `/jewelry-media/${attached.id}?preview=1`] as const] : []),
    ]
    for (const [where, visitor, url] of checks) {
      expect((await fetchFrom(visitor, url)).status, `an anonymous visitor gets nothing from the ${where} for a draft photo`).toBe(404)
    }

    await publish(page, id, texts.nameFr)
    if (onShop) {
      expect(await fetchFrom(onShop, `/jewelry-media/${attached.id}`), 'the storefront serves a published product\'s photo to anyone').toEqual({ status: 200, type: 'image/jpeg' })
      expect((await fetchFrom(onShop, `/jewelry-media/${unused.id}`)).status, 'a library photo no published product uses stays private').toBe(404)
    }
    expect((await fetchFrom(onManager, `/jewelry-media/${unused.id}?preview=1`)).status, 'the preview needs the owner').toBe(404)
    expect((await fetchFrom(page, `/jewelry-media/${unused.id}?preview=1`)).status, 'the owner previews any library photo').toBe(200)
  } finally {
    await managerVisitor.close()
    await shopVisitor?.close()
  }
})
