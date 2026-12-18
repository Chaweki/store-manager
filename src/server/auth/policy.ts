// The authentication policy of the native backend, in one place.
//
// The numbers are those that Payload's `users` collection (Payload 3.90.2,
// since removed) configured: an eight-hour session, five failed attempts and
// then a fifteen-minute lock. They are constants here, not configuration:
// changing one is a security decision, not a deployment setting.
//
// Every refusal of the authentication modules carries one of these reasons.
// They are deliberately few: a failed sign-in never says whether the account
// exists, is inactive, is locked or simply had another password.

import type { PasswordWorkLimiter } from './password-work'
import type { SessionSigningKey } from './session-token'
import { nativeReasons } from '../security/native-error'

/** Users.ts `tokenExpiration`: the life of a session from sign-in (and from a refresh). */
export const SESSION_LIFETIME_SECONDS = 8 * 60 * 60

/** Users.ts `maxLoginAttempts`: the failed attempts that lock an account. */
export const MAX_LOGIN_ATTEMPTS = 5

/** Users.ts `lockTime`: how long a locked account stays locked. */
export const LOCK_TIME_SECONDS = 15 * 60

/**
 * The longest wait for an owner or session row lock inside an authentication
 * transaction. A longer wait fails closed ('unavailable'), never open.
 */
export const AUTH_LOCK_TIMEOUT = '5s'

/** Payload's `defaultMaxTextLength`: no stored password or e-mail can be longer. */
export const MAX_CREDENTIAL_LENGTH = 40_000

/**
 * The clock-skew rule, applied to session tokens: a token issued more than
 * this far in the application clock's future is refused (the issue time comes
 * from the database, so a larger gap means the two clocks disagree).
 */
export const MAX_CLOCK_SKEW_SECONDS = 5

/**
 * The process-wide bound on PBKDF2 work (`password-work.ts`): at most this many
 * password computations at once, and this many sign-ins waiting for one. Each
 * computation occupies one of libuv's four default threads for its whole
 * duration (600,000 iterations), so two leave headroom for file, DNS, zlib and
 * other crypto work. The caller passes these, or its own, to
 * `createPasswordWorkLimiter`, once per process.
 */
export const PASSWORD_WORK_DEFAULTS = Object.freeze({ concurrency: 2, maxQueue: 8 })

/** The shortest new password the owner may set, once trimmed: the rule of scripts/bootstrap-owner.ts. */
export const MIN_PASSWORD_LENGTH = 16

export const AUTH_REASONS = nativeReasons(
  /** Sign-in or fresh re-authentication refused: unknown e-mail, wrong password, inactive or locked account alike. */
  'invalid-credentials',
  /** The token, or the session it names, is not (or no longer) valid: tampered, expired, revoked, or its owner inactive. */
  'invalid-session',
  /** The credentials are not two strings of acceptable length; nothing was read. */
  'credentials-malformed',
  /** The signing secret is not acceptable (shorter than Payload's 32 characters, or the example settings' placeholder). */
  'signing-secret',
  /** The cookie builder was given an unusable token, date or flag. */
  'cookie-arguments',
  /** A users or users_sessions row did not have the shape Payload 3.90.2 gives it. */
  'auth-row',
  /** Every password computation slot and queue place is taken: refused at once, before any attempt is counted. */
  'busy',
  /** The password-work limiter or permit is missing or malformed (a programming error). */
  'password-work-options',
  /** `authorizeSession` was not given the handle of an open transaction (a programming error). */
  'transaction-required',
  /** Only some of the reviewed authentication definers are installed; nothing was sent. */
  'auth-definers',
  /** The reviewed definers are installed and do not provide this write (refresh, sign-out everywhere). */
  'writes-restricted',
  /** The owner-account definers (095-owner-account.sql) are not installed; nothing was written. */
  'account-definers',
  /** The new password is shorter than MIN_PASSWORD_LENGTH once trimmed, or too long; nothing was read. */
  'password-weak',
  /** The new password is the current one; nothing was read. */
  'password-unchanged',
)

/** What every authentication operation needs besides its connection, injected by the caller. */
export type AuthDependencies = {
  /** From `sessionSigningKey(secret)`; the same secret as Payload's `DJS_PAYLOAD_SECRET`. */
  readonly signingKey: SessionSigningKey
  /** The application clock, in milliseconds since the epoch. Used for token expiry only; sessions expire on database time. */
  readonly now: () => number
  /**
   * Optional: the password-work limiter. Left out, every sign-in and
   * re-authentication shares `processPasswordWorkLimiter()`; pass one only to
   * override it (tests, another policy).
   */
  readonly passwordWork?: PasswordWorkLimiter
}
