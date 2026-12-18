// The process-wide bound on PBKDF2 work, with real 600,000-iteration computations.
import { randomBytes } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { hashPassword, verifyPassword } from './password'
import { admitPasswordWork, createPasswordWorkLimiter, holdsPasswordWork, passwordWorkLoad, releasePasswordWork, type PasswordWorkLimiter } from './password-work'
import { PASSWORD_WORK_DEFAULTS } from './policy'
import { NativeOperationError } from '../security/native-error'

/** What a sign-in does with the limiter: admission, then PBKDF2 under the permit (the dummy work here: no stored hash). */
async function attempt(limiter: PasswordWorkLimiter, track: { inFlight: number; max: number; order: number[] }, index: number) {
  const admittedAt = Date.now()
  const permit = await admitPasswordWork(limiter, 'auth.sign-in')
  track.inFlight += 1
  track.max = Math.max(track.max, track.inFlight)
  track.order.push(index)
  try {
    await verifyPassword(permit, `guess ${index}`, null)
    return Date.now() - admittedAt
  } finally {
    track.inFlight -= 1
    releasePasswordWork(permit)
  }
}

describe('password-work limiter', () => {
  it('has defaults that leave libuv threads free (2 of 4), and refuses malformed options', () => {
    expect(PASSWORD_WORK_DEFAULTS).toEqual({ concurrency: 2, maxQueue: 8 })
    for (const options of [{ concurrency: 0, maxQueue: 1 }, { concurrency: 1.5, maxQueue: 1 }, { concurrency: 65, maxQueue: 1 }, { concurrency: 1, maxQueue: -1 }, { concurrency: 1, maxQueue: 10_001 }, {}, null]) {
      expect(() => createPasswordWorkLimiter(options as never), JSON.stringify(options)).toThrow(NativeOperationError)
    }
  })

  it('never runs more than the limit at once, serves the queue in order, and refuses the overflow at once', async () => {
    const limiter = createPasswordWorkLimiter({ concurrency: 2, maxQueue: 3 })
    const track = { inFlight: 0, max: 0, order: [] as number[] }
    let sampledMax = 0
    const sampler = setInterval(() => { sampledMax = Math.max(sampledMax, passwordWorkLoad(limiter)!.active) }, 2)
    const started = Date.now()
    const outcomes = await Promise.all(Array.from({ length: 10 }, (_, index) => attempt(limiter, track, index).then(
      (ms) => ({ index, admitted: true as const, ms }),
      (error: unknown) => ({ index, admitted: false as const, ms: Date.now() - started, error }),
    )))
    clearInterval(sampler)
    const refused = outcomes.filter((outcome) => !outcome.admitted)
    const admitted = outcomes.filter((outcome) => outcome.admitted)
    expect(admitted.map((outcome) => outcome.index)).toEqual([0, 1, 2, 3, 4])
    expect(refused.map((outcome) => outcome.index)).toEqual([5, 6, 7, 8, 9])
    const quickestAdmitted = Math.min(...admitted.map((outcome) => outcome.ms))
    for (const outcome of refused) {
      expect((outcome as { error?: unknown }).error).toMatchObject({ category: 'unavailable', reason: 'busy', operation: 'auth.sign-in' })
      // Refused at once: well before even the first computation (about 100–160 ms here) finished.
      expect(outcome.ms).toBeLessThan(quickestAdmitted / 2)
    }
    expect(track.max).toBe(2)
    expect(sampledMax).toBeLessThanOrEqual(2)
    expect(track.order).toEqual([0, 1, 2, 3, 4])
    expect(passwordWorkLoad(limiter)).toEqual({ active: 0, waiting: 0 })
    console.log('EVIDENCE password-work bound', JSON.stringify({ concurrency: 2, maxQueue: 3, calls: 10, maxInFlight: track.max, admitted: admitted.length, refusedBusy: refused.length, slowestAdmittedMs: Math.max(...admitted.map((outcome) => outcome.ms)) }))
  }, 60_000)

  it('passes a released slot to the next waiter, ignores a second release, and holds a permit only while it is held', async () => {
    const limiter = createPasswordWorkLimiter({ concurrency: 1, maxQueue: 1 })
    const first = await admitPasswordWork(limiter, 'auth.sign-in')
    const waiting = admitPasswordWork(limiter, 'auth.sign-in')
    expect(passwordWorkLoad(limiter)).toEqual({ active: 1, waiting: 1 })
    await expect(admitPasswordWork(limiter, 'auth.sign-in')).rejects.toMatchObject({ reason: 'busy' })
    releasePasswordWork(first)
    releasePasswordWork(first)
    const second = await waiting
    expect(holdsPasswordWork(first)).toBe(false)
    expect(holdsPasswordWork(second)).toBe(true)
    expect(passwordWorkLoad(limiter)).toEqual({ active: 1, waiting: 0 })
    // New hashes are bounded too.
    expect((await hashPassword(second, randomBytes(9).toString('hex'))).hash).toMatch(/^pbkdf2-sha256-v1:/)
    releasePasswordWork(second)
    expect(passwordWorkLoad(limiter)).toEqual({ active: 0, waiting: 0 })
    await expect(hashPassword(second, 'x')).rejects.toMatchObject({ reason: 'password-work-options' })
    await expect(admitPasswordWork({} as never, 'auth.sign-in')).rejects.toMatchObject({ reason: 'password-work-options' })
    expect(passwordWorkLoad({} as never)).toBeNull()
  }, 30_000)
})
