// The reviewed authentication definers (database/v3/profile/07-030-runtime-auth.sql).
//
// Under the staged
// Manager login the runtime holds no direct DML on `users` or `users_sessions`;
// sign-in, re-authentication and sign-out write them only through five
// SECURITY DEFINER functions, which perform exactly the statements of
// `login.ts` and `sessions.ts` (same order, same owner lock, same lockout).
//
// Which path a transaction takes is decided by the database, in that
// transaction, by its first statement:
// - all five functions installed: the definers, and nothing else. Refresh and
//   sign-out everywhere are not provided there (no function may extend a
//   session; neither is used by the Manager), and the legacy-hash rehash is
//   skipped (no sign-in function may write a password hash; only the owner's
//   own password change, 095-owner-account.sql, does);
// - none installed (a database where the application's own role holds the
//   writes, as before the staged profile): the direct statements, unchanged.
//   Under the staged runtime they are refused by privilege (42501), so a
//   missing definer fails closed, never open;
// - some but not all: refused, nothing sent ('unavailable' / 'auth-definers').
// No configuration, variable or credential chooses the path.

import { AUTH_REASONS } from './policy'
import type { Queryable } from '../db/queryable'
import { NativeOperationError, sqlStateOf } from '../security/native-error'

const R = AUTH_REASONS

/** The reviewed functions, as `to_regprocedure` reads them. */
export const AUTH_DEFINER_SIGNATURES: readonly string[] = Object.freeze([
  'public.djs_auth_reserve_by_email(text)',
  'public.djs_auth_reserve_for_session(integer,text)',
  'public.djs_auth_start_session(integer,text,text,text,text,uuid)',
  'public.djs_auth_release_attempt(integer,text)',
  'public.djs_auth_sign_out(integer,text)',
])

/** How many of the reviewed functions exist; schema-qualified, so no search_path can substitute one. */
export const AUTH_DEFINERS_SQL = 'SELECT count(*) FILTER (WHERE pg_catalog.to_regprocedure(s.signature) IS NOT NULL)::int AS installed FROM pg_catalog.unnest($1::text[]) AS s(signature)'

export const RESERVE_BY_EMAIL_DEFINER_SQL = 'SELECT user_id AS id, stored_hash AS hash, stored_salt AS salt, attempts FROM public.djs_auth_reserve_by_email($1::text)'
export const RESERVE_FOR_SESSION_DEFINER_SQL = 'SELECT user_id AS id, stored_hash AS hash, stored_salt AS salt, attempts FROM public.djs_auth_reserve_for_session($1::integer, $2::text)'
export const START_SESSION_DEFINER_SQL = 'SELECT signed_in_at AS created_at, session_expires_at AS expires_at FROM public.djs_auth_start_session($1::integer, $2::text, $3::text, $4::text, $5::text, $6::uuid)'
export const RELEASE_ATTEMPT_DEFINER_SQL = 'SELECT public.djs_auth_release_attempt($1::integer, $2::text) AS released'
export const SIGN_OUT_DEFINER_SQL = 'SELECT public.djs_auth_sign_out($1::integer, $2::text) AS revoked'

/**
 * The owner-account definers of 095-owner-account.sql, with the
 * five above. The password change and the sign-out of other sessions run only through them: no direct statement.
 */
export const ACCOUNT_DEFINER_SIGNATURES: readonly string[] = Object.freeze([
  ...AUTH_DEFINER_SIGNATURES,
  'public.djs_auth_change_password(integer,text,text,text,text,text,text)',
  'public.djs_auth_end_other_sessions(integer,text)',
])
export const CHANGE_PASSWORD_DEFINER_SQL = 'SELECT public.djs_auth_change_password($1::integer, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text) AS ended'
export const END_OTHER_SESSIONS_DEFINER_SQL = 'SELECT public.djs_auth_end_other_sessions($1::integer, $2::text) AS ended'

/** The definers' refusals (030-runtime-auth.sql): fixed SQLSTATEs, no values. */
export const DEFINER_STATES = Object.freeze({ invalidInput: 'DA001', credentialsRefused: 'DA003', sessionRefused: 'DA004' })

export type AuthWritePath = 'definers' | 'direct'

/** The first statement of every authentication write transaction. */
export async function authWritePath(transaction: Queryable, operation: string): Promise<AuthWritePath> {
  const rows = (await transaction.query(AUTH_DEFINERS_SQL, [[...AUTH_DEFINER_SIGNATURES]])).rows
  const installed = rows.length === 1 && typeof rows[0] === 'object' && rows[0] !== null ? (rows[0] as { installed?: unknown }).installed : undefined
  if (installed === AUTH_DEFINER_SIGNATURES.length) return 'definers'
  if (installed === 0) return 'direct'
  throw new NativeOperationError(operation, 'unavailable', null, R['auth-definers'])
}

/** Refused, nothing written, unless every owner-account definer is installed (an installation made before 095 needs its upgrade step). */
export async function requireAccountDefiners(transaction: Queryable, operation: string): Promise<void> {
  const rows = (await transaction.query(AUTH_DEFINERS_SQL, [[...ACCOUNT_DEFINER_SIGNATURES]])).rows
  const installed = rows.length === 1 && typeof rows[0] === 'object' && rows[0] !== null ? (rows[0] as { installed?: unknown }).installed : undefined
  if (installed !== ACCOUNT_DEFINER_SIGNATURES.length) throw new NativeOperationError(operation, 'unavailable', null, R['account-definers'])
}

/** How many sessions an owner-account definer ended: one row, a non-negative integer. */
export function endedSessionsOf(rows: readonly unknown[]): number | null {
  const ended = rows.length === 1 && typeof rows[0] === 'object' && rows[0] !== null ? (rows[0] as { ended?: unknown }).ended : undefined
  return typeof ended === 'number' && Number.isSafeInteger(ended) && ended >= 0 ? ended : null
}

/** A refusal raised by a definer, as the module's own refusal; anything else is rethrown unchanged. */
export function definerRefusal(error: unknown, operation: string, refusals: { readonly credentials: () => NativeOperationError; readonly session: () => NativeOperationError }): never {
  const state = sqlStateOf(error)
  if (state === DEFINER_STATES.credentialsRefused) throw refusals.credentials()
  if (state === DEFINER_STATES.sessionRefused) throw refusals.session()
  if (state === DEFINER_STATES.invalidInput) throw new NativeOperationError(operation, 'unreadable', null, R['auth-row'])
  throw error
}

/** Refresh and sign-out everywhere where only the reviewed definers may write: not provided. */
export function notProvided(operation: string): NativeOperationError {
  return new NativeOperationError(operation, 'unavailable', null, R['writes-restricted'])
}
