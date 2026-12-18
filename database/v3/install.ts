// V3 profile installer. Applies database/v3/profile/ in manifest order, as the database's owner: a
// CREATEROLE login that is not a superuser (the local installer login). Each file runs in a
// session of its own (its own transaction; a failure rolls that file back and stops). Afterwards, and also after a
// failed file, the installer's self-granted SET/INHERIT memberships are released, so it keeps only the ADMIN
// membership PostgreSQL gives the creator of a role. A failed install is not resumable (the ledger refuses any
// repetition): discard the cluster. The migrations must have been applied first, by the same login.
//
// It refuses before connecting when a file's bytes differ from the manifest's sha256. The SQL guard in every file
// refuses a superuser, a database not confirmed by name, a missing createrole_self_grant, default privileges that
// would grant the new objects to other roles, and any order or repetition
// other than the manifest's (public.djs_v3_install_ledger). Passwords are not set here: operators install through
// database/v3/local.ts (through `npm run setup`), which applies the migrations, sets the passwords and verifies.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Client } from 'pg'

import { PROFILE_MANIFESTS, V3_PROFILE_ROLES, type Manifest } from './profile-manifest'

export type ProfileStep = { file: string; sha256: string; text: string }

/**
 * The committed profile, hash-checked against its manifest (database/v3/profile/manifest.json). A manifest that names a
 * provider is not the local one and is refused.
 */
export function readV3Profile(root: string): ProfileStep[] {
  const dir = join(root, 'database', 'v3', 'profile')
  const manifest = JSON.parse(readFileSync(join(dir, PROFILE_MANIFESTS.local), 'utf8')) as Manifest
  if ((manifest as { provider?: unknown }).provider !== undefined) throw new Error(`V3 install: ${PROFILE_MANIFESTS.local} is not the local manifest`)
  return [...manifest.files].sort((a, b) => a.position - b.position).map((entry, index) => {
    if (entry.position !== index) throw new Error(`V3 install: the manifest's positions are not 0..${manifest.files.length - 1}`)
    const text = readFileSync(join(dir, entry.file), 'utf8').replace(/\r\n/g, '\n')
    if (createHash('sha256').update(text, 'utf8').digest('hex') !== entry.sha256) throw new Error(`V3 install: ${entry.file} differs from the manifest`)
    return { file: entry.file, sha256: entry.sha256, text }
  })
}

/** Runs one profile file in a fresh session of the installer, with the confirmation and self-grant settings. */
export async function applyV3File(connect: () => Promise<Client>, database: string, step: ProfileStep): Promise<void> {
  const client = await connect()
  try {
    await client.query("SELECT pg_catalog.set_config('djs.v3_install_database', $1, false)", [database])
    await client.query("SET createrole_self_grant = 'set, inherit'")
    await client.query(step.text)
  } catch (error) {
    throw new Error(`V3 install: ${step.file} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  } finally {
    await client.end().catch(() => undefined)
  }
}

/** The installer's memberships in the profile's roles (file 17's djs_v3_media_gate too): each must end ADMIN only (no SET, no INHERIT). */
export async function installerMemberships(client: Client): Promise<Array<{ role: string; admin: boolean; inherit: boolean; set: boolean; grantor: string }>> {
  return (await client.query(`SELECT g.rolname AS role, m.admin_option AS admin, m.inherit_option AS inherit, m.set_option AS set,
      pg_catalog.pg_get_userbyid(m.grantor) AS grantor
    FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
    WHERE m.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user) AND g.rolname = ANY ($1::text[])
    ORDER BY 1, 5`, [[...V3_PROFILE_ROLES]])).rows
}

/**
 * Releases the SET/INHERIT memberships createrole_self_grant gave the installer (grantor: the installer itself). After
 * a complete install, also checks that exactly one ADMIN-only membership per profile role is left.
 * Exported for an upgrade that applies one file at a time and releases them after each file.
 */
export async function releaseSelfGrants(connect: () => Promise<Client>, complete: boolean): Promise<void> {
  const client = await connect()
  try {
    const installer = (await client.query('SELECT current_user AS u')).rows[0].u as string
    for (const membership of await installerMemberships(client)) {
      if (membership.grantor === installer && !membership.admin) {
        await client.query(`REVOKE ${client.escapeIdentifier(membership.role)} FROM CURRENT_USER GRANTED BY CURRENT_USER`)
      }
    }
    const left = await installerMemberships(client)
    const wrong = left.filter((m) => !m.admin || m.inherit || m.set)
    if (wrong.length || (complete && left.length !== V3_PROFILE_ROLES.length)) {
      throw new Error(`V3 install: the installer's memberships are not ADMIN-only, one per role (${JSON.stringify(left)})`)
    }
  } finally {
    await client.end().catch(() => undefined)
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function installV3Profile(connect: () => Promise<Client>, options: { database: string; root?: string }): Promise<string[]> {
  const steps = readV3Profile(options.root ?? process.cwd())
  let failure: unknown
  try {
    for (const step of steps) await applyV3File(connect, options.database, step)
  } catch (error) {
    failure = error
  }
  // Also after a failed file: the files before it are committed, and the ledger refuses a re-run, so nothing else would
  // release the memberships in the roles they created.
  try {
    await releaseSelfGrants(connect, failure === undefined)
  } catch (error) {
    if (failure === undefined) throw error
    throw new Error(`${messageOf(failure)}; releasing the installer's self-granted memberships also failed: ${messageOf(error)}`, { cause: failure })
  }
  if (failure !== undefined) throw failure
  return steps.map((s) => s.file)
}

/**
 * Upgrades an installed profile to the manifest: the install ledger must be exactly the manifest's
 * first positions (same positions and file names), and only
 * the files after it are applied, in order, each in its own transaction (its guard re-checks the ledger), as the
 * installer. The installer's self-granted memberships are released afterwards, as after an install. Refuses before
 * connecting when a file's bytes differ from the manifest. Disposable databases only: upgrading a persistent one is
 * outside this function's scope.
 */
export async function upgradeV3Profile(connect: () => Promise<Client>, options: { database: string; root?: string }): Promise<string[]> {
  const steps = readV3Profile(options.root ?? process.cwd())
  const reader = await connect()
  let installed: Array<{ position: number; file: string }>
  try {
    if (!(await reader.query("SELECT pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL AS present")).rows[0].present) throw new Error('V3 upgrade: no V3 profile is installed in this database')
    installed = (await reader.query('SELECT position, file FROM public.djs_v3_install_ledger ORDER BY position')).rows as Array<{ position: number; file: string }>
  } finally {
    await reader.end().catch(() => undefined)
  }
  if (installed.length === 0 || installed.length > steps.length || installed.some((row, index) => row.position !== index || row.file !== steps[index].file)) {
    throw new Error(`V3 upgrade: the installed ledger (${installed.map((row) => `${row.position}:${row.file}`).join(', ') || 'empty'}) is not the start of ${PROFILE_MANIFESTS.local}`)
  }
  const missing = steps.slice(installed.length)
  if (missing.length === 0) return []
  let failure: unknown
  try {
    for (const step of missing) await applyV3File(connect, options.database, step)
  } catch (error) {
    failure = error
  }
  try {
    await releaseSelfGrants(connect, failure === undefined)
  } catch (error) {
    if (failure === undefined) throw error
    throw new Error(`${messageOf(failure)}; releasing the installer's self-granted memberships also failed: ${messageOf(error)}`, { cause: failure })
  }
  if (failure !== undefined) throw failure
  return missing.map((s) => s.file)
}
