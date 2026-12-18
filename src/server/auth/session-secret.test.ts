// The session signing secret the native session module refuses before it derives any key: missing, shorter than 32
// characters, or the example settings' placeholder. The removed Payload configuration refused the placeholder at start,
// but no longer ran at the Manager's runtime once Payload was removed from it. The Manager's start-up refuses the same
// secrets (src/cms/manager-startup.ts). No Payload is loaded here.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { NativeOperationError } from '../security/native-error'
import { sessionSigningKey } from './session-token'

function refusal(secret: unknown): unknown {
  try {
    sessionSigningKey(secret as string)
    return null
  } catch (error) {
    return error
  }
}

describe('the session signing secret', () => {
  it('refuses the example settings\' placeholder, whatever its length', () => {
    for (const secret of ['replace-with-at-least-32-random-characters', `replace-with-${'x'.repeat(64)}`]) {
      const error = refusal(secret)
      expect(error, secret).toBeInstanceOf(NativeOperationError)
      expect(error, secret).toMatchObject({ category: 'invalid', reason: 'signing-secret' })
    }
  })

  it('refuses the exact values the example settings files publish', () => {
    for (const file of ['../../../.env.example']) {
      const value = /^DJS_PAYLOAD_SECRET=(.*)$/m.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))?.[1]
      expect(value, file).toBeTruthy()
      expect(refusal(value), file).toMatchObject({ category: 'invalid', reason: 'signing-secret' })
    }
  })

  it('still refuses a missing or short secret', () => {
    for (const secret of [undefined, '', 'x'.repeat(31)]) expect(refusal(secret), String(secret)).toMatchObject({ category: 'invalid', reason: 'signing-secret' })
  })

  it('accepts a fresh secret of at least 32 characters, also one that contains the placeholder after its start', () => {
    expect(refusal('x'.repeat(32))).toBeNull()
    expect(refusal(`${'y'.repeat(32)}replace-with-`)).toBeNull()
  })
})
