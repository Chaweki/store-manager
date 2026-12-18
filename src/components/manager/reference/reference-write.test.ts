// The reference-write helper against a mocked fetch: the three requests in order (reauth → issue → write), the
// byte-identical bodies, the exact content type and nonce headers, every answer of the routes mapped to one outcome,
// and no request ever sent twice.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { JSON_NONCE_CONTENT_TYPE, JSON_NONCE_MAX_BODY_BYTES } from '@/cms/manager-json-nonce'
import { PRICING_REFERENCE_OPERATIONS } from '@/cms/pricing-reference-writes'
import {
  NONCE_SEND_WINDOW_MS, REAUTH_PATH, REFERENCE_ROUTE_TEXTS, REFERENCE_WRITE_CONTENT_TYPE, REFERENCE_WRITE_MAX_BYTES, REFERENCE_WRITE_PATHS,
  referenceWrite, referenceWriteBytes, type ReferenceWriteBodies, type ReferenceWriteDependencies, type ReferenceWriteOperation,
} from './reference-write'

type Answer = { status: number; body?: unknown } | 'network'
type Call = { path: string; init: RequestInit }

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A fetch that answers `answers` in order and records each call; a fourth call fails the test. */
function server(...answers: Answer[]) {
  const calls: Call[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ path: String(input), init: init ?? {} })
    const answer = answers[calls.length - 1]
    if (answer === undefined) throw new Error(`unexpected request ${calls.length}`)
    if (answer === 'network') throw new TypeError('Failed to fetch')
    return json(answer.status, answer.body)
  })
  let clock = 1_000
  const dependencies: ReferenceWriteDependencies = { fetch: fetcher as unknown as typeof fetch, now: () => clock }
  return { calls, fetcher, dependencies, advance: (ms: number) => { clock += ms } }
}

const REAUTH_OK: Answer = { status: 200, body: { reauthenticated: true } }
const ISSUED: Answer = { status: 200, body: { nonce: 'nonce-token-1' } }
const RATE: ReferenceWriteBodies['exchange-rate-set'] = { profile: 3, base: 'EUR', quote: 'DZD', rate: '152.2500000000', expectedActive: 2, expectedRevision: 1 }
const header = (call: Call, name: string) => new Headers(call.init.headers).get(name)
const text = (body: BodyInit | null | undefined) => new TextDecoder().decode(body as Uint8Array)

describe('reference write · the sequence', () => {
  it('uses the routes’ own paths, content type and body limit', () => {
    for (const operation of Object.keys(PRICING_REFERENCE_OPERATIONS) as ReferenceWriteOperation[]) {
      expect(REFERENCE_WRITE_PATHS[operation]).toBe(PRICING_REFERENCE_OPERATIONS[operation].path)
    }
    expect(Object.keys(REFERENCE_WRITE_PATHS).sort()).toEqual(Object.keys(PRICING_REFERENCE_OPERATIONS).sort())
    expect(REFERENCE_WRITE_CONTENT_TYPE).toBe(JSON_NONCE_CONTENT_TYPE)
    expect(REFERENCE_WRITE_MAX_BYTES).toBe(JSON_NONCE_MAX_BODY_BYTES)
  })

  it('compares the routes’ own refusal texts, which the sources still hold', () => {
    const root = process.cwd()
    const source = (file: string) => readFileSync(join(root, file), 'utf8')
    const answers = source('src/cms/pricing-reference-writes.ts')
    const nonce = source('src/cms/manager-json-nonce.ts')
    const ownerCheck = source('src/cms/manager-route.ts')
    expect(answers).toContain(`jsonError('${REFERENCE_ROUTE_TEXTS.invalidRequest}', 400)`)
    expect(answers).toContain(`jsonError('${REFERENCE_ROUTE_TEXTS.signIn}', 401)`)
    expect(answers).toContain(`jsonError('${REFERENCE_ROUTE_TEXTS.paused}', 503)`)
    expect(answers).toContain(`jsonError('${REFERENCE_ROUTE_TEXTS.unavailable}', 503)`)
    expect(answers).toContain(`jsonError('${REFERENCE_ROUTE_TEXTS.invalidOrigin}', 403)`)
    expect(nonce).toContain(`const invalidRequest = '${REFERENCE_ROUTE_TEXTS.invalidRequest}'`)
    expect(nonce).toContain(`const invalidNonce = '${REFERENCE_ROUTE_TEXTS.invalidNonce}'`)
    expect(nonce).toContain(`const signIn = '${REFERENCE_ROUTE_TEXTS.signIn}'`)
    expect(nonce).toContain(`const unavailable = '${REFERENCE_ROUTE_TEXTS.unavailable}'`)
    expect(nonce).toContain(`'${REFERENCE_ROUTE_TEXTS.tooLarge}'`)
    expect(ownerCheck).toContain(`'${REFERENCE_ROUTE_TEXTS.ownerCheckFailed}'`)
  })

  it('re-authenticates, issues, then writes the byte-identical body, and answers « saved » with the id', async () => {
    const { calls, dependencies } = server(REAUTH_OK, ISSUED, { status: 200, body: { status: 'saved', id: 7, rates: [] } })
    await expect(referenceWrite('exchange-rate-set', RATE, 'secret-password', dependencies)).resolves.toEqual({ status: 'saved', id: 7 })
    expect(calls.map((call) => call.path)).toEqual([REAUTH_PATH, '/manager/api/pricing/rates', '/manager/api/pricing/rates'])
    const [reauth, issue, write] = calls
    for (const call of calls) {
      expect(call.init.method).toBe('POST')
      expect(call.init.credentials).toBe('same-origin')
      expect(header(call, 'content-type')).toBe('application/json')
    }
    // The password reaches the re-authentication only.
    expect(JSON.parse(reauth.init.body as string)).toEqual({ password: 'secret-password' })
    expect(text(issue.init.body)).not.toContain('secret-password')
    // The nonce headers, one per request, never both.
    expect(header(issue, 'x-djs-nonce-issue')).toBe('1')
    expect(header(issue, 'x-djs-nonce')).toBeNull()
    expect(header(write, 'x-djs-nonce')).toBe('nonce-token-1')
    expect(header(write, 'x-djs-nonce-issue')).toBeNull()
    // Serialized once: the very same bytes, equal to the canonical JSON of the body.
    expect(write.init.body).toBe(issue.init.body)
    expect(issue.init.body).toBeInstanceOf(Uint8Array)
    expect(text(issue.init.body)).toBe(JSON.stringify(RATE))
  })

  it('sends each operation to its own route with its body', async () => {
    const bodies: { [O in ReferenceWriteOperation]: ReferenceWriteBodies[O] } = {
      'rate-profile-create': { kind: 'official', label: 'Banque A (fictive)' },
      'rate-profile-deactivate': { profile: 4 },
      'exchange-rate-set': RATE,
      'store-rules-set': { increments: { DZD: 100000 }, expectedActive: null, expectedRevision: null },
    }
    for (const operation of Object.keys(bodies) as ReferenceWriteOperation[]) {
      const { calls, dependencies } = server(REAUTH_OK, ISSUED, { status: 200, body: { status: 'saved', id: 1 } })
      await expect(referenceWrite(operation, bodies[operation] as never, 'pw', dependencies)).resolves.toEqual({ status: 'saved', id: 1 })
      expect(calls.slice(1).map((call) => call.path)).toEqual([REFERENCE_WRITE_PATHS[operation], REFERENCE_WRITE_PATHS[operation]])
      expect(text(calls[2].init.body)).toBe(JSON.stringify(bodies[operation]))
    }
  })

  it('refuses a body over 4 096 bytes, or no password, before any request', async () => {
    const { fetcher, dependencies } = server()
    const label = 'é'.repeat(2100)
    expect(referenceWriteBytes<'rate-profile-create'>({ kind: 'custom', label })).toBeNull()
    await expect(referenceWrite('rate-profile-create', { kind: 'custom', label }, 'pw', dependencies)).resolves.toEqual({ status: 'invalid' })
    await expect(referenceWrite('exchange-rate-set', RATE, '', dependencies)).resolves.toEqual({ status: 'invalid' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('reference write · every answer mapped, nothing retried', () => {
  it('the re-authentication: refused password, ended session, refusals, unavailable, network — never the route', async () => {
    const cases: Array<[Answer, string]> = [
      [{ status: 401, body: { error: 'Invalid credentials' } }, 'credentials_refused'],
      [{ status: 401, body: { error: 'Sign in as the owner' } }, 'session_ended'],
      [{ status: 400, body: { error: 'Invalid request' } }, 'invalid'],
      [{ status: 403, body: { error: 'Invalid origin' } }, 'invalid'],
      [{ status: 413, body: { error: 'Request too large' } }, 'invalid'],
      [{ status: 503, body: { error: 'Sign-in is temporarily unavailable. Please try again.' } }, 'unavailable'],
      [{ status: 500 }, 'unavailable'],
      ['network', 'network'],
    ]
    for (const [answer, status] of cases) {
      const { calls, dependencies } = server(answer)
      await expect(referenceWrite('exchange-rate-set', RATE, 'pw', dependencies)).resolves.toEqual({ status })
      expect(calls).toHaveLength(1)
    }
  })

  it('the issue: every refusal ends before the write, as « nothing written »', async () => {
    const cases: Array<[Answer, string]> = [
      [{ status: 400, body: { error: 'Invalid request' } }, 'invalid'],
      [{ status: 413, body: { error: 'Request too large' } }, 'invalid'],
      [{ status: 401, body: { error: 'Sign in as the owner' } }, 'session_ended'],
      [{ status: 403, body: { error: 'Invalid origin' } }, 'invalid'],
      [{ status: 503, body: { error: 'Unavailable' } }, 'unavailable'],
      [{ status: 503, body: { error: 'Changes are paused; try again later' } }, 'paused'],
      [{ status: 500, body: { error: 'x' } }, 'unavailable'],
      [{ status: 200, body: { nonce: 12 } }, 'unavailable'],
      [{ status: 200, body: null }, 'unavailable'],
      ['network', 'network'],
    ]
    for (const [answer, status] of cases) {
      const { calls, dependencies } = server(REAUTH_OK, answer)
      await expect(referenceWrite('store-rules-set', { increments: {}, expectedActive: null, expectedRevision: null }, 'pw', dependencies)).resolves.toEqual({ status })
      expect(calls).toHaveLength(2)
    }
  })

  it('the write: every answer of the route, each once; a lost or unreadable answer is « outcome unknown »', async () => {
    const cases: Array<[Answer, string]> = [
      [{ status: 400, body: { error: 'Invalid request' } }, 'invalid'],
      [{ status: 401, body: { error: 'Sign in as the owner' } }, 'session_ended'],
      [{ status: 403, body: { status: 'reauthentication_required' } }, 'reauthentication_required'],
      [{ status: 403, body: { error: 'Invalid nonce' } }, 'reauthentication_required'],
      [{ status: 403, body: { error: 'Invalid origin' } }, 'invalid'],
      [{ status: 409, body: { status: 'conflict' } }, 'conflict'],
      [{ status: 409 }, 'outcome_unknown'],
      [{ status: 413, body: { error: 'Request too large' } }, 'invalid'],
      [{ status: 503, body: { error: 'Changes are paused; try again later' } }, 'paused'],
      [{ status: 503, body: { error: 'Unavailable' } }, 'unavailable'],
      [{ status: 500, body: { error: 'The Manager is temporarily unavailable. Please try again.' } }, 'unavailable'],
      [{ status: 500, body: { error: 'Unable to confirm the change. Reload the page to check what was recorded.' } }, 'outcome_unknown'],
      [{ status: 502 }, 'outcome_unknown'],
      // Once the write is sent, a refusal status without the route's own text may come from a proxy or the
      // platform after the write committed: never « nothing written ».
      [{ status: 503 }, 'outcome_unknown'],
      [{ status: 503, body: { error: 'Service Unavailable' } }, 'outcome_unknown'],
      [{ status: 400 }, 'outcome_unknown'],
      [{ status: 401, body: { error: 'Unauthorized' } }, 'outcome_unknown'],
      [{ status: 403 }, 'outcome_unknown'],
      [{ status: 413, body: null }, 'outcome_unknown'],
      [{ status: 200, body: { status: 'saved' } }, 'outcome_unknown'],
      [{ status: 200, body: { status: 'saved', id: 0 } }, 'outcome_unknown'],
      [{ status: 200, body: { status: 'unchanged', id: 3 } }, 'outcome_unknown'],
      ['network', 'outcome_unknown'],
    ]
    for (const [answer, status] of cases) {
      const { calls, dependencies } = server(REAUTH_OK, ISSUED, answer)
      await expect(referenceWrite('exchange-rate-set', RATE, 'pw', dependencies)).resolves.toEqual({ status })
      // Never retried: exactly one write, whatever the answer.
      expect(calls).toHaveLength(3)
    }
  })

  it('does not send a write whose nonce may have expired (30 s) while the issue was answered', async () => {
    const { calls, dependencies, advance } = server(REAUTH_OK, ISSUED)
    const slow = dependencies.fetch
    const late: ReferenceWriteDependencies = { ...dependencies, fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await slow(input, init)
      if (new Headers(init?.headers).get('x-djs-nonce-issue') === '1') advance(NONCE_SEND_WINDOW_MS)
      return response
    }) as typeof fetch }
    await expect(referenceWrite('exchange-rate-set', RATE, 'pw', late)).resolves.toEqual({ status: 'unavailable' })
    expect(calls).toHaveLength(2)
  })
})
