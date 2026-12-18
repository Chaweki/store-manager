// The restricted creation's wire fields, parsed once for the writer (server.ts) and the issuer
// (src/issuer), and what its grant binds. Local/test and native hosted mode, like the rest of src/writer.
import { parseProductDraftInput } from '../cms/input'
import { EMPTY_REQUEST, type GrantBinding } from './product-operations'

export type DraftFields = { slug: string; nameFr: string; nameAr: string; descriptionFr: string; descriptionAr: string }

export const CREATION_FIELDS = ['slug', 'nameFr', 'nameAr', 'descriptionFr', 'descriptionAr'] as const
/** The creation's body keys, sorted: the five fields and the envelope. */
export const CREATION_KEYS = 'descriptionAr,descriptionFr,nameAr,nameFr,operation,operationId,ownerId,slug,version'
/** The creation receipt lookup's body keys, sorted. */
export const CREATION_RECEIPT_KEYS = 'operation,operationId,ownerId,version'

/** The five fields as the creation stores them (trimmed by parseProductDraftInput), or null for a 400. */
export function parseCreationFields(body: Readonly<Record<string, unknown>>): DraftFields | null {
  // PostgreSQL text cannot hold U+0000; refused here as invalid input, as the draft save does (draft-input.ts).
  if (CREATION_FIELDS.some((key) => { const value = body[key]; return typeof value !== 'string' || value.includes('\u0000') })) return null
  const form = new FormData()
  for (const key of CREATION_FIELDS) form.set(key, body[key] as string)
  const parsed = parseProductDraftInput(form)
  if (typeof parsed === 'string') return null
  return { slug: parsed.slug, nameFr: parsed.nameFr, nameAr: parsed.nameAr, descriptionFr: parsed.descriptionFr, descriptionAr: parsed.descriptionAr }
}

/**
 * A creation binds no target and no revision, and the five stored fields, as
 * djs_create_bilingual_draft builds its grant request (002, database/v3/profile/04-002-creation-receipts.sql).
 */
export function creationGrant(fields: DraftFields): GrantBinding {
  return {
    target: null,
    expectedRevision: null,
    requestSql: "pg_catalog.jsonb_build_object('slug', $1::text, 'nameFr', $2::text, 'descriptionFr', $3::text, 'nameAr', $4::text, 'descriptionAr', $5::text)",
    requestValues: [fields.slug, fields.nameFr, fields.descriptionFr, fields.nameAr, fields.descriptionAr],
  }
}

/** The creation receipt lookup binds the operation id only (002 djs_get_creation_receipt). */
export const CREATION_RECEIPT_GRANT: GrantBinding = Object.freeze({ target: null, expectedRevision: null, ...EMPTY_REQUEST })

/** The creation and its receipt lookup, as the writer (draft-database.ts) and the V3 Manager run them. */
export const CREATE_DRAFT_SQL = 'SELECT * FROM public.djs_create_bilingual_draft($1,$2,$3,$4,$5,$6,$7)'
export const CREATION_RECEIPT_SQL = 'SELECT * FROM public.djs_get_creation_receipt($1,$2)'

/** The creation's arguments: the owner (text, as 002 takes it), the operation id, then the five stored fields. */
export function creationValues(ownerId: string, operationId: string, input: DraftFields): unknown[] {
  return [ownerId, operationId, input.slug, input.nameFr, input.descriptionFr, input.nameAr, input.descriptionAr]
}

/** The created (or found) draft from its rows: null for a lookup that found none; any other shape is an error. */
export function createdDraftOf(rows: readonly Readonly<Record<string, unknown>>[], lookup: boolean): { productId: number; stableId: string } | null {
  if (lookup && rows.length === 0) return null
  const row = rows[0]
  if (rows.length !== 1 || !Number.isSafeInteger(row.product_id) || (row.product_id as number) <= 0 || typeof row.stable_id !== 'string' || !/^DEMO-CMS-[0-9a-f-]{36}$/.test(row.stable_id)) {
    throw new Error('Invalid database result')
  }
  return { productId: row.product_id as number, stableId: row.stable_id }
}
