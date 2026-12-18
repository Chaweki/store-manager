/**
 * The session cookie's value in a Cookie header, read the same way
 * by every reader: the Manager's pages (`ownerSession()`), its routes (sign-out,
 * re-authentication, the draft nonce, the local proof) and the writer.
 *
 * Pairs split on `;` and spaces; the name must match exactly. The value is
 * returned only when the name occurs exactly once, with `=`, and decodes.
 * Anything else is `ambiguous` and every reader fails closed on it: a second
 * occurrence of the name, or a bare `name` pair (which Next's own parser reads
 * as the value "true"), can be planted by a sibling subdomain or over plain
 * HTTP. Readers that disagreed let a sign-out read one value while the pages
 * and the writer authenticated another.
 */
export type SessionCookieState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'single'; readonly value: string }
  | { readonly kind: 'ambiguous' }

export function sessionCookieState(cookieHeader: string, name: string): SessionCookieState {
  let found: string | null = null
  let count = 0
  for (const pair of cookieHeader.split(/; */)) {
    const at = pair.indexOf('=')
    const pairName = at === -1 ? pair.trim() : pair.slice(0, at)
    if (pairName !== name) continue
    count += 1
    if (at === -1) return { kind: 'ambiguous' }
    found = pair.slice(at + 1)
  }
  if (count === 0 || found === null) return { kind: 'absent' }
  if (count > 1) return { kind: 'ambiguous' }
  try {
    return { kind: 'single', value: decodeURIComponent(found) }
  } catch {
    return { kind: 'ambiguous' }
  }
}

/** The value when the name occurs exactly once and decodes; null when absent or ambiguous. */
export function cookieValueOf(cookieHeader: string, name: string): string | null {
  const state = sessionCookieState(cookieHeader, name)
  return state.kind === 'single' ? state.value : null
}
