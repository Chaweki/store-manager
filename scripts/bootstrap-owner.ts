import { Pool } from 'pg'

import { databaseProfile } from '../src/cms/database-profile'
import { hashPassword } from '../src/server/auth/password'
import { admitPasswordWork, processPasswordWorkLimiter, releasePasswordWork } from '../src/server/auth/password-work'
import { isMain } from './native-admin'
import { refuseV3Authority } from '../src/cms/v2-operator-guard'

// The owner account is created with native hashing (Payload's
// current `pbkdf2-sha256-v1` format, src/server/auth/password.ts) and one
// INSERT, never through Payload, whose user writes are retired (Users.ts).
// As before, it refuses when any account exists, and keeps the credentials in
// the ignored local environment file. The e-mail is stored as Payload stored
// it (trimmed, lower case), which is what the native sign-in looks up.
//
// The bootstrap itself is `createFirstOwner`, which
// `npm run setup` reuses on the V3 development database (whose name the
// local profile below refuses). Run as a script, this file behaves as before.

type Sql = { query(text: string, values?: unknown[]): Promise<{ rowCount: number | null }> }

/** The e-mail (trimmed, lower case) and password of the first owner, checked; throws the fixed message otherwise. */
function ownerInput(rawEmail: string | undefined, password: string | undefined): { email: string; password: string } {
  const email = rawEmail?.trim().toLowerCase()
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !password || password.length < 16 || password.startsWith('replace-with-')) {
    throw new Error('Set DJS_OWNER_EMAIL and a 16+ character DJS_OWNER_PASSWORD in the ignored local environment file')
  }
  return { email, password }
}

/**
 * Creates the first owner account on `client` (the database's owner): true when created, false when an account already
 * exists (nothing is changed then). Throws on an invalid e-mail or password, or 'Owner bootstrap failed'.
 */
export async function createFirstOwner(client: Sql, rawEmail: string | undefined, rawPassword: string | undefined): Promise<boolean> {
  const { email, password } = ownerInput(rawEmail, rawPassword)
  const permit = await admitPasswordWork(processPasswordWorkLimiter(), 'owner-bootstrap')
  let stored: { hash: string; salt: string }
  try {
    stored = await hashPassword(permit, password)
  } finally {
    releasePasswordWork(permit)
  }
  try {
    await client.query('BEGIN')
    // Two bootstraps at once cannot both see an empty table.
    await client.query('LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE')
    const inserted = await client.query(
      `INSERT INTO public.users (email, hash, salt, role, active, login_attempts)
       SELECT $1, $2, $3, 'owner', true, 0 WHERE NOT EXISTS (SELECT 1 FROM public.users)
       RETURNING id`,
      [email, stored.hash, stored.salt],
    )
    const created = inserted.rowCount === 1
    await client.query(created ? 'COMMIT' : 'ROLLBACK')
    return created
  } catch {
    await client.query('ROLLBACK').catch(() => undefined)
    throw new Error('Owner bootstrap failed')
  }
}

if (isMain(import.meta.url)) {
  refuseV3Authority('scripts/bootstrap-owner.ts') // a V2 script, refused under V3 first (createFirstOwner stays importable)
  ownerInput(process.env.DJS_OWNER_EMAIL, process.env.DJS_OWNER_PASSWORD) // refused before any connection, as before
  const pool = new Pool(databaseProfile().pool)
  const client = await pool.connect()
  let created = false
  try {
    created = await createFirstOwner(client, process.env.DJS_OWNER_EMAIL, process.env.DJS_OWNER_PASSWORD)
  } finally {
    client.release()
    await pool.end()
  }
  if (!created) throw new Error('Owner bootstrap refused: an account already exists')
  console.log('Local owner created; credentials remain in the ignored local environment file')
  process.exit(0)
}
