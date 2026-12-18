import { hashPassword } from '../src/server/auth/password'
import { admitPasswordWork, processPasswordWorkLimiter, releasePasswordWork } from '../src/server/auth/password-work'

// A disposable owner for the HTTP proofs and the integration tests, inserted with native hashing: Payload's writes to
// `users` were retired (Users.ts was removed). Test databases only; the callers check that.

type Sql = { query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }

/** Inserts an active owner (e-mail trimmed and lower case, as Payload stored it) and returns its id. */
export async function insertNativeOwner(db: Sql, email: string, password: string): Promise<number> {
  const permit = await admitPasswordWork(processPasswordWorkLimiter(), 'proof-owner')
  let stored: { hash: string; salt: string }
  try {
    stored = await hashPassword(permit, password)
  } finally {
    releasePasswordWork(permit)
  }
  const { rows } = await db.query(
    "INSERT INTO public.users (email, hash, salt, role, active, login_attempts) VALUES ($1, $2, $3, 'owner', true, 0) RETURNING id",
    [email.trim().toLowerCase(), stored.hash, stored.salt],
  )
  return Number(rows[0].id)
}
