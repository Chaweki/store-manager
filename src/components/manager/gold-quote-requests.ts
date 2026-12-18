import type { RegistryCurrency } from '@/domain/currency-registry'
import type { Karat } from '@/domain/gold-quote'
import type { GoldQuoteReplacementRequestV2 } from '@/domain/gold-quote-v2'

// The browser side of one gold-quote write, through the existing route
// src/app/(manager)/manager/api/gold-quotes/route.ts. No password and no nonce for gold quotes: one POST.
//
// Every currency, USD included, sends `{ karat, currency, amountPerGram, expectedActiveQuoteId }`
// (src/domain/gold-quote-v2.ts, parseGoldQuoteReplacementRequestV2), answered with `quotesV2`, the history in every currency.
//
// Every answer maps to one outcome. « saved » is believed only from a 200 that says so and carries the history the
// route always returns with it; « nothing was saved » only from an answer that states it (409 conflict or unchanged,
// a refusal before the write). Anything else, no answer included, never claims either: the page asks to reload.

export const GOLD_QUOTE_PATH = '/manager/api/gold-quotes'

/** A request gives up after this long; its outcome is then unknown. */
export const GOLD_QUOTE_REQUEST_TIMEOUT_MS = 15_000

/** The body of a stated-currency quote. */
export interface StatedGoldQuoteBody {
  readonly karat: Karat
  readonly currency: RegistryCurrency
  readonly amountPerGram: string
  readonly expectedActiveQuoteId: number | null
}

export type GoldQuoteRequestBody = StatedGoldQuoteBody

/** The body the route expects: every currency stated, USD included; `amountPerGram` is already canonical (`readTypedAmountPerGram`). */
export function goldQuoteRequestBody(request: GoldQuoteReplacementRequestV2): GoldQuoteRequestBody {
  return { karat: request.karat, currency: request.currency, amountPerGram: request.amountPerGram, expectedActiveQuoteId: request.expectedActiveQuoteId }
}

export type GoldQuoteWriteStatus =
  /** 200 `{ status: 'saved' }` with the history: the quote is saved. */
  | 'saved'
  /** 409 `{ status: 'conflict' }` with the history: the reviewed quote was no longer the active one. Nothing saved. */
  | 'conflict'
  /** 409 `{ status: 'unchanged' }`: the same amount as the active quote. Nothing saved. */
  | 'unchanged'
  /** 400 or 413 (the body was refused before the write), or 403 « Invalid origin ». Nothing saved. */
  | 'invalid'
  /** 401 « Sign in as the owner »: no owner session, or it was revoked before the write. Nothing saved. */
  | 'session_ended'
  /** 503 « Changes are paused; try again later »: the restore fence is closed. Nothing saved. */
  | 'paused'
  /** 500 « The Manager is temporarily unavailable »: the owner check failed before the write. Nothing saved. */
  | 'unavailable'
  /** No answer (network failure, time-out): the quote may or may not be saved. */
  | 'network'
  /** Any other answer, the route's own 500 « Unable to confirm » included: the quote may or may not be saved. */
  | 'outcome_unknown'

export interface GoldQuoteWriteOutcome { readonly status: GoldQuoteWriteStatus }

// The route's fixed error texts that tell answers apart (route.ts; `jsonError` and `checkedOwnerSession` in
// src/cms/manager-route.ts), compared, never shown. gold-quote-requests.test.ts checks that the route's sources still
// hold each of them. Plain constants, so the interface catalogue does not take them for messages.
const ORIGIN_REFUSED = 'Invalid origin'
const NOT_SIGNED_IN = 'Sign in as the owner'
const CHANGES_PAUSED = 'Changes are paused; try again later'
const OWNER_CHECK_FAILED = 'The Manager is temporarily unavailable. Please try again.'

export const GOLD_QUOTE_ROUTE_TEXTS = Object.freeze({ origin: ORIGIN_REFUSED, signIn: NOT_SIGNED_IN, paused: CHANGES_PAUSED, unavailable: OWNER_CHECK_FAILED })

const outcome = (status: GoldQuoteWriteStatus): GoldQuoteWriteOutcome => Object.freeze({ status })

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * The outcome of the route's answer. A saved or conflicting answer must carry the history under `quotesV2`.
 */
export function goldQuoteOutcome(status: number, body: unknown): GoldQuoteWriteOutcome {
  const answer = isPlainObject(body) ? body : null
  const history = Array.isArray(answer?.quotesV2)
  const error = typeof answer?.error === 'string' ? answer.error : null
  if (status === 200) return answer?.status === 'saved' && history ? outcome('saved') : outcome('outcome_unknown')
  if (status === 409) {
    if (answer?.status === 'conflict' && history) return outcome('conflict')
    if (answer?.status === 'unchanged') return outcome('unchanged')
    return outcome('outcome_unknown')
  }
  if (status === 400 || status === 413) return outcome('invalid')
  if (status === 403 && error === GOLD_QUOTE_ROUTE_TEXTS.origin) return outcome('invalid')
  if (status === 401 && error === GOLD_QUOTE_ROUTE_TEXTS.signIn) return outcome('session_ended')
  if (status === 503 && error === GOLD_QUOTE_ROUTE_TEXTS.paused) return outcome('paused')
  if (status === 500 && error === GOLD_QUOTE_ROUTE_TEXTS.unavailable) return outcome('unavailable')
  return outcome('outcome_unknown')
}

/** Sends one replacement and reads the answer. Never throws, never retries. `fetcher` is a test seam. */
export async function submitGoldQuote(request: GoldQuoteReplacementRequestV2, fetcher: typeof fetch = (input, init) => fetch(input, init)): Promise<GoldQuoteWriteOutcome> {
  const body = goldQuoteRequestBody(request)
  let response: Response
  try {
    response = await fetcher(GOLD_QUOTE_PATH, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(GOLD_QUOTE_REQUEST_TIMEOUT_MS),
    })
  } catch {
    return outcome('network')
  }
  let json: unknown = null
  try { json = await response.json() } catch { json = null }
  return goldQuoteOutcome(response.status, json)
}
