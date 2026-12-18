import { createHash } from 'node:crypto'

/**
 * What a single-use nonce is bound to: the sha256 of the session cookie's digest, the method, the path and the exact
 * request body, as one JSON array. A nonce issued for one request is refused for any other.
 */
export function nonceBinding(session: string, method: string, path: string, body: string): string {
  return createHash('sha256').update(JSON.stringify([session, method, path, body])).digest('hex')
}
