import { describe, expect, it } from 'vitest'

import { reauthRefusalOf } from './reauth-refusal'

const answer = (status: number, body: unknown) => new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('reauthRefusalOf: only the identifiable refusals of POST /manager/api/auth/reauth get their own words', () => {
  it('401 « Invalid credentials » is a refused password', async () => {
    expect(await reauthRefusalOf(answer(401, { error: 'Invalid credentials' }))).toBe('password')
  })

  it('401 « Sign in as the owner » is an ended session', async () => {
    expect(await reauthRefusalOf(answer(401, { error: 'Sign in as the owner' }))).toBe('session_ended')
  })

  it('anything else is general: another 401 text, no body, a body that is not JSON, any 403', async () => {
    for (const response of [
      answer(401, { error: 'Something else' }), answer(401, undefined), answer(401, 'not json'), answer(401, ['Invalid credentials']),
      answer(401, { error: 401 }), answer(403, { error: 'Invalid credentials' }), answer(403, { error: 'Invalid origin' }),
    ]) expect(await reauthRefusalOf(response)).toBe('other')
  })
})
