// Native read of the exchange-rate profiles (« sources de taux »), owner only.
//
// Every profile, unpaginated, ordered by id: its kind (descriptive only), the owner's label as stored (NFC, at most 256
// UTF-16 code units, no control or format character: the domain's `isStoredProfileLabel`), its author and DB-owned
// creation time, and its deactivation (time and author, set once, never cleared), or none. The table and its guards
// are the exchange-rate migration's (20261129_210000_r29_s3a_exchange_rate_profiles). The Manager login reads them
// through its SELECT grant (database/v3/profile/00-roles.sql); only users.id and users.email are read of the authors.

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { PROFILE_KINDS, isStoredProfileLabel, type ProfileBindingV2, type ProfileKind } from '../../../domain/calculated-price-draft-v2'
import { UnreadableRow, ascendingIds, authorOf, isId, isRow, isUtcInstant, readRows, utcText, type AuthorLabel } from './shared'

export const RATE_PROFILE_HISTORY_OPERATION = 'pricing-reference.profiles'

/** The columns of one profile, with its author and deactivator; `p` is exchange_rate_profiles. */
export const RATE_PROFILE_COLUMNS = `p.id,
  p.kind::text AS kind,
  p.label,
  ${utcText('p.created_at')} AS created_at,
  c.id AS author_id,
  c.email AS author_email,
  ${utcText('p.deactivated_at')} AS deactivated_at,
  d.id AS deactivated_by_id,
  d.email AS deactivated_by_email`

export const RATE_PROFILE_HISTORY_SQL = `SELECT ${RATE_PROFILE_COLUMNS}
FROM public.exchange_rate_profiles p
LEFT JOIN public.users c ON c.id = p.created_by_id
LEFT JOIN public.users d ON d.id = p.deactivated_by_id
ORDER BY p.id`

export interface RateProfileDeactivation {
  readonly at: string
  readonly by: AuthorLabel
}

export interface RateProfileRecord {
  readonly id: number
  readonly kind: ProfileKind
  /** The owner's label, verbatim as stored. */
  readonly label: string
  readonly createdAt: string
  readonly createdBy: AuthorLabel
  /** Null while the profile is active (set once, never cleared). */
  readonly deactivation: RateProfileDeactivation | null
}

function isProfileKind(value: unknown): value is ProfileKind {
  return typeof value === 'string' && (PROFILE_KINDS as readonly string[]).includes(value)
}

/** Maps one row of RATE_PROFILE_COLUMNS to the record, or throws. */
export function rateProfileFromRow(row: unknown): RateProfileRecord {
  if (!isRow(row)) throw new UnreadableRow()
  const createdBy = authorOf(row.author_id, row.author_email)
  if (!isId(row.id) || !isProfileKind(row.kind) || !isStoredProfileLabel(row.label) || !isUtcInstant(row.created_at) || !createdBy) throw new UnreadableRow()
  let deactivation: RateProfileDeactivation | null = null
  if (row.deactivated_at !== null || row.deactivated_by_id !== null || row.deactivated_by_email !== null) {
    // Both or neither (the table's CHECK); a deactivation whose author cannot be read is unreadable, never « active ».
    const by = authorOf(row.deactivated_by_id, row.deactivated_by_email)
    if (!isUtcInstant(row.deactivated_at) || !by) throw new UnreadableRow()
    deactivation = Object.freeze({ at: row.deactivated_at, by })
  }
  return Object.freeze({ id: row.id, kind: row.kind, label: row.label, createdAt: row.created_at, createdBy, deactivation })
}

/** Every profile, for an authenticated active owner only, complete or not at all. */
export async function readRateProfilesNative(db: Queryable, principal: OwnerPrincipal): Promise<RateProfileRecord[]> {
  return readRows(RATE_PROFILE_HISTORY_OPERATION, db, principal, RATE_PROFILE_HISTORY_SQL, null, rateProfileFromRow, ascendingIds)
}

/** True while the profile takes new drafts and rates. */
export function isActiveProfile(profile: RateProfileRecord): boolean {
  return profile.deactivation === null
}

/** What a converted draft binds of its profile, by value (`ProfileBindingV2`). */
export function profileBindingOf(profile: RateProfileRecord): ProfileBindingV2 {
  return Object.freeze({ profileId: profile.id, kind: profile.kind, label: profile.label })
}
