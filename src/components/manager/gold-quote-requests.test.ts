import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LEGACY_GOLD_QUOTE_CURRENCY, parseGoldQuoteReplacementRequestV2, STATED_GOLD_QUOTE_CURRENCIES, type GoldQuoteReplacementRequestV2 } from '@/domain/gold-quote-v2'
import { GOLD_QUOTE_PATH, GOLD_QUOTE_ROUTE_TEXTS, goldQuoteOutcome, goldQuoteRequestBody, submitGoldQuote } from './gold-quote-requests'

const legacy: GoldQuoteReplacementRequestV2 = { karat: 18, currency: LEGACY_GOLD_QUOTE_CURRENCY, amountPerGram: '70.0000', expectedActiveQuoteId: 4 }
const stated: GoldQuoteReplacementRequestV2 = { karat: 22, currency: STATED_GOLD_QUOTE_CURRENCIES[0], amountPerGram: '101.5000', expectedActiveQuoteId: null }
const history = [{ id: 1 }]

describe('the body of a gold-quote write (no password, no nonce)', () => {
  it('states USD like any other currency; the retired USD-only body is refused by the route', () => {
    const body = goldQuoteRequestBody(legacy)
    expect(body).toEqual({ karat: 18, currency: 'USD', amountPerGram: '70.0000', expectedActiveQuoteId: 4 })
    const parsed = parseGoldQuoteReplacementRequestV2(JSON.parse(JSON.stringify(body)))
    expect(parsed.ok && parsed.request).toEqual({ karat: 18, currency: 'USD', amountPerGram: '70.0000', expectedActiveQuoteId: 4 })
    expect(parseGoldQuoteReplacementRequestV2({ karat: 18, usdPerGram: '70.0000', expectedActiveQuoteId: 4 })).toEqual({ ok: false, errors: [{ code: 'invalid_currency' }] })
  })

  it.each(STATED_GOLD_QUOTE_CURRENCIES)('sends the stated body for %s, read back by the route as a v2 request', (currency) => {
    const body = goldQuoteRequestBody({ ...stated, currency })
    expect(body).toEqual({ karat: 22, currency, amountPerGram: '101.5000', expectedActiveQuoteId: null })
    const parsed = parseGoldQuoteReplacementRequestV2(JSON.parse(JSON.stringify(body)))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.request).toMatchObject({ karat: 22, currency, amountPerGram: '101.5000', expectedActiveQuoteId: null })
    }
  })
})

describe('the route answers', () => {
  it('believes a save or a conflict only with the history under quotesV2', () => {
    expect(goldQuoteOutcome(200, { status: 'saved', quotesV2: history })).toEqual({ status: 'saved' })
    expect(goldQuoteOutcome(409, { status: 'conflict', quotesV2: history })).toEqual({ status: 'conflict' })
    expect(goldQuoteOutcome(409, { status: 'unchanged', quotesV2: history })).toEqual({ status: 'unchanged' })
  })

  it('maps each refusal made before the write to its own outcome', () => {
    expect(goldQuoteOutcome(400, { error: 'Invalid gold quote' })).toEqual({ status: 'invalid' })
    expect(goldQuoteOutcome(413, { error: 'Gold quote request too large' })).toEqual({ status: 'invalid' })
    expect(goldQuoteOutcome(403, { error: GOLD_QUOTE_ROUTE_TEXTS.origin })).toEqual({ status: 'invalid' })
    expect(goldQuoteOutcome(401, { error: GOLD_QUOTE_ROUTE_TEXTS.signIn })).toEqual({ status: 'session_ended' })
    expect(goldQuoteOutcome(503, { error: GOLD_QUOTE_ROUTE_TEXTS.paused })).toEqual({ status: 'paused' })
    expect(goldQuoteOutcome(500, { error: GOLD_QUOTE_ROUTE_TEXTS.unavailable })).toEqual({ status: 'unavailable' })
  })

  it.each([
    [200, { status: 'saved' }],
    [200, { status: 'saved', quotes: history }],
    [200, { status: 'saved', quotes: history }],
    [409, { status: 'conflict', quotes: history }],
    [200, { status: 'conflict', quotesV2: history }],
    [200, null],
    [409, { status: 'conflict' }],
    [409, { status: 'saved', quotesV2: history }],
    [500, { error: 'Unable to confirm the gold quote. Reload the page to check the current quote.' }],
    [500, null],
    [503, { error: 'Something else' }],
    [401, { error: 'Unauthorized' }],
    [403, { error: 'Forbidden' }],
    [502, '<html>'],
    [204, undefined],
    [200, [{ status: 'saved', quotesV2: history }]],
  ])('never claims a save, or that nothing was saved, without saying so (%i, %j)', (status, body) => {
    expect(goldQuoteOutcome(status, body)).toEqual({ status: 'outcome_unknown' })
  })

  it('still finds every text it relies on in the route and the owner check', () => {
    const root = process.cwd()
    const route = readFileSync(join(root, 'src/app/(manager)/manager/api/gold-quotes/route.ts'), 'utf8')
    const ownerCheck = readFileSync(join(root, 'src/cms/manager-route.ts'), 'utf8')
    expect(route).toContain(`'${GOLD_QUOTE_ROUTE_TEXTS.origin}', 403`)
    expect(route).toContain(`'${GOLD_QUOTE_ROUTE_TEXTS.signIn}', 401`)
    expect(route).toContain(`'${GOLD_QUOTE_ROUTE_TEXTS.paused}', 503`)
    expect(ownerCheck).toContain(`'${GOLD_QUOTE_ROUTE_TEXTS.unavailable}'`)
    expect(route).toContain('{ status: result.status, quotesV2: result.quotes }')
    expect(route).not.toContain('quotes: result.quotes }')
  })
})

describe('submitGoldQuote', () => {
  it('posts the exact body once, same-origin and uncached, and reads the answer for that body', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Response.json({ status: 'saved', quotesV2: history }, { status: 200 })
    }) as typeof fetch
    await expect(submitGoldQuote(legacy, fetcher)).resolves.toEqual({ status: 'saved' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(GOLD_QUOTE_PATH)
    expect(calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ karat: 18, currency: 'USD', amountPerGram: '70.0000', expectedActiveQuoteId: 4 })
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('reads a stated answer under quotesV2, never quotes', async () => {
    const answer = (json: unknown, status: number) => (async () => Response.json(json, { status })) as typeof fetch
    await expect(submitGoldQuote(stated, answer({ status: 'saved', quotesV2: history }, 200))).resolves.toEqual({ status: 'saved' })
    await expect(submitGoldQuote(stated, answer({ status: 'saved', quotes: history }, 200))).resolves.toEqual({ status: 'outcome_unknown' })
  })

  it('reports a missing answer as a network failure and an unreadable one as unknown', async () => {
    const thrown = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    await expect(submitGoldQuote(stated, thrown)).resolves.toEqual({ status: 'network' })
    const html = (async () => new Response('<html>', { status: 200 })) as typeof fetch
    await expect(submitGoldQuote(stated, html)).resolves.toEqual({ status: 'outcome_unknown' })
  })
})
