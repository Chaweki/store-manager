// The process-wide bound on password work.
//
// One PBKDF2 at 600,000 iterations holds one libuv thread for its whole
// duration, and libuv has four by default, shared with file access,
// `dns.lookup`, zlib and every other crypto call of the process. Payload 3.90.2
// skips PBKDF2 for an unknown e-mail or a locked account; the native sign-in
// does not (equal-cost dummy work, so that no answer says whether the account
// exists). Unbounded, a few dozen concurrent anonymous sign-ins would therefore
// stall the whole process, the owner's own sign-in included.
//
// So every PBKDF2 of the authentication modules — a verification, the dummy
// work, a new hash — needs a permit from one limiter per process:
// - at most `concurrency` permits are held at once;
// - at most `maxQueue` callers wait for one, first come first served;
// - beyond that, admission is refused at once with 'unavailable' / 'busy'.
// A sign-in asks for its permit before any database statement, so a refused
// sign-in has counted no attempt and read nothing. The permit covers the
// attempt's reservation and its password check, so the dummy work of an
// unknown account runs inside the same bound as a real check: timing stays
// uniform among admitted sign-ins.
//
// This bounds the process's CPU and thread use; it is not a rate limit. A route
// or proxy rate limit per client is still needed in front of it.
//
// One limiter per process: `AuthDependencies.passwordWork` may be left out, and
// then every sign-in shares `processPasswordWorkLimiter()`, created once with
// the policy defaults. A caller that builds its dependencies per request
// therefore still shares one bound. An explicit limiter overrides it (tests,
// another policy). The default lives in this module instance: a bundler that
// duplicates the module makes one bound per copy.

import { AUTH_REASONS, PASSWORD_WORK_DEFAULTS } from './policy'
import { NativeOperationError } from '../security/native-error'

export const PASSWORD_WORK_OPERATION = 'auth.password-work'

declare const limiterBrand: unique symbol
/** Opaque: the process default (`processPasswordWorkLimiter`), or one made with `createPasswordWorkLimiter` and injected (`AuthDependencies.passwordWork`). */
export type PasswordWorkLimiter = { readonly [limiterBrand]: true }

declare const permitBrand: unique symbol
/** Opaque: proof of admission, required by `verifyPassword` and `hashPassword`; release it with `releasePasswordWork`. */
export type PasswordPermit = { readonly [permitBrand]: true }

type LimiterState = { readonly concurrency: number; readonly maxQueue: number; active: number; readonly waiting: Array<(permit: PasswordPermit) => void> }
type PermitState = { readonly limiter: LimiterState; held: boolean }

const limiters = new WeakMap<object, LimiterState>()
const permits = new WeakMap<object, PermitState>()

function misuse(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unavailable', null, AUTH_REASONS['password-work-options'])
}

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
}

/** One limiter for the process. Concurrency 1–64, queue 0–10,000 (see `PASSWORD_WORK_DEFAULTS`). */
export function createPasswordWorkLimiter(options: { readonly concurrency: number; readonly maxQueue: number }): PasswordWorkLimiter {
  const concurrency = options?.concurrency
  const maxQueue = options?.maxQueue
  if (!boundedInteger(concurrency, 1, 64) || !boundedInteger(maxQueue, 0, 10_000)) throw misuse(PASSWORD_WORK_OPERATION)
  const handle = Object.freeze(Object.create(null)) as PasswordWorkLimiter
  limiters.set(handle, { concurrency, maxQueue, active: 0, waiting: [] })
  return handle
}

let processDefault: PasswordWorkLimiter | null = null

/** The process's shared limiter, with `PASSWORD_WORK_DEFAULTS`, created on first use. */
export function processPasswordWorkLimiter(): PasswordWorkLimiter {
  processDefault ??= createPasswordWorkLimiter(PASSWORD_WORK_DEFAULTS)
  return processDefault
}

function newPermit(limiter: LimiterState): PasswordPermit {
  const permit = Object.freeze(Object.create(null)) as PasswordPermit
  permits.set(permit, { limiter, held: true })
  return permit
}

/**
 * A permit now, or when one is released (in arrival order). Refused at once,
 * with 'unavailable' / 'busy', when the queue is full: call it before any
 * statement that would count an attempt.
 */
export function admitPasswordWork(limiterHandle: PasswordWorkLimiter, operation: string): Promise<PasswordPermit> {
  const limiter = typeof limiterHandle === 'object' && limiterHandle !== null ? limiters.get(limiterHandle) : undefined
  if (!limiter) return Promise.reject(misuse(operation))
  if (limiter.active < limiter.concurrency) {
    limiter.active += 1
    return Promise.resolve(newPermit(limiter))
  }
  if (limiter.waiting.length >= limiter.maxQueue) return Promise.reject(new NativeOperationError(operation, 'unavailable', null, AUTH_REASONS.busy))
  return new Promise((resolve) => { limiter.waiting.push(resolve) })
}

/** Ends a permit; the slot passes to the next waiter. Idempotent. */
export function releasePasswordWork(permitHandle: PasswordPermit): void {
  const permit = typeof permitHandle === 'object' && permitHandle !== null ? permits.get(permitHandle) : undefined
  if (!permit || !permit.held) return
  permit.held = false
  const next = permit.limiter.waiting.shift()
  if (next) next(newPermit(permit.limiter))
  else permit.limiter.active -= 1
}

/** True while the permit is held: what `password.ts` checks before any PBKDF2. */
export function holdsPasswordWork(permitHandle: unknown): boolean {
  return typeof permitHandle === 'object' && permitHandle !== null && permits.get(permitHandle)?.held === true
}

/** For monitoring and tests: permits held and callers waiting. Carries no data about any caller. */
export function passwordWorkLoad(limiterHandle: PasswordWorkLimiter): { readonly active: number; readonly waiting: number } | null {
  const limiter = typeof limiterHandle === 'object' && limiterHandle !== null ? limiters.get(limiterHandle) : undefined
  return limiter ? Object.freeze({ active: limiter.active, waiting: limiter.waiting.length }) : null
}
