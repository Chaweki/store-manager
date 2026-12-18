// What rotating the session signing secret (DJS_PAYLOAD_SECRET) does, for the credential rotation design: every cookie
// signed under the old secret is refused under the new one, so a rotation ends every session (every owner signs in
// again), and a partial rotation, the Manager and the issuer on different secrets, fails closed: the issuer refuses the
// Manager's cookies, so no grant is issued.
import { describe, expect, it } from 'vitest'

import { SESSION_LIFETIME_SECONDS } from './policy'
import { readSessionToken, sessionSigningKey, signSessionToken } from './session-token'

const OLD_SECRET = `old-${'a'.repeat(44)}`
const NEW_SECRET = `new-${'b'.repeat(44)}`
const NOW = Date.UTC(2026, 10, 16, 12, 0, 0)
const claims = { userId: 7, sessionId: '0b7c4a52-1f0e-4c1a-9d2b-7e6f5a4b3c2d', issuedAt: NOW / 1000, expiresAt: NOW / 1000 + SESSION_LIFETIME_SECONDS }

describe('rotating the session signing secret', () => {
  it('ends every session signed under the old secret', () => {
    const before = signSessionToken(sessionSigningKey(OLD_SECRET), claims)
    expect(readSessionToken(sessionSigningKey(OLD_SECRET), before, NOW)).toMatchObject({ userId: 7, sessionId: claims.sessionId })
    expect(readSessionToken(sessionSigningKey(NEW_SECRET), before, NOW)).toBeNull()
  })

  it('fails closed on a partial rotation: a cookie the Manager signs under the new secret is refused by an issuer still on the old one, and the reverse', () => {
    const manager = sessionSigningKey(NEW_SECRET)
    const issuer = sessionSigningKey(OLD_SECRET)
    expect(readSessionToken(issuer, signSessionToken(manager, claims), NOW)).toBeNull()
    expect(readSessionToken(manager, signSessionToken(issuer, claims), NOW)).toBeNull()
  })

  it('recovers once both hold the new secret: new sign-ins verify on both sides', () => {
    const token = signSessionToken(sessionSigningKey(NEW_SECRET), claims)
    expect(readSessionToken(sessionSigningKey(NEW_SECRET), token, NOW)).not.toBeNull()
  })
})
