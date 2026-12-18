
// Sending one decision the owner records (an overlap review or a below-basis
// acknowledgement) to its Manager route and reading the answer. Only an answer
// that states what happened is believed; anything else is "failed", which never
// claims that a decision was or was not recorded.

export type DecisionOutcome =
  | { readonly status: 'recorded'; readonly id: number }
  /** The server's state moved since the page was rendered; nothing was recorded. */
  | { readonly status: 'stale_draft' | 'quote_changed' | 'conflict' | 'already_acknowledged' | 'statement_changed' }
  /** The server refused the request itself; nothing was recorded. */
  | { readonly status: 'invalid' }
  | { readonly status: 'not_found' }
  /** Unknown outcome: the screen claims nothing and asks for a reload. */
  | { readonly status: 'failed' }

const MOVED = ['stale_draft', 'quote_changed', 'conflict', 'already_acknowledged', 'statement_changed'] as const

export function decisionOutcome(status: number, body: unknown, idField: 'reviewId' | 'acknowledgementId'): DecisionOutcome {
  const answer = body && typeof body === 'object' ? body as Record<string, unknown> : null
  const id = answer?.[idField]
  if (status === 200 && answer?.status === 'recorded' && typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return { status: 'recorded', id }
  const moved = MOVED.find((each) => each === answer?.status)
  if (status === 409 && moved) return { status: moved }
  if (status === 400) return { status: 'invalid' }
  if (status === 404) return { status: 'not_found' }
  return { status: 'failed' }
}
