// The store settings the owner edits in « Paramètres ». Five public values: the store's name in French (required) and
// Arabic, its WhatsApp number, its enquiry e-mail and its appointment link. They are public storefront information,
// never a secret. While the store is a demonstration they are shown, never wired: no contact becomes a link.
//
// Two rules, kept apart on purpose:
// - the stored form (`isStoredStoreSettings`): exactly the CHECK constraints of the table
//   (src/migrations/20261120_120000_m8_store_settings.ts), which every writer meets, the reviewed definer
//   included. The table's regular expressions are these `STORED_PATTERNS`, character for character (a unit test reads
//   the migration and compares). The native reads refuse a row that does not meet it.
// - the owner's input (`validateStoreSettingsInput`): what the form and the route accept. It normalizes first (NFC,
//   Unicode trim, an empty value as "not configured", a WhatsApp number compacted to E.164, a link as its normalized
//   URL), refuses what a stored value may not hold, and names the problem per field. Its result always meets the
//   stored form.
//
// Pure: no I/O, no clock.

export type StoreSettingsValues = {
  /** Required: the store's name as French and English pages show it. */
  readonly nameFr: string
  /** Optional: the name Arabic pages show; null means they show `nameFr`. */
  readonly nameAr: string | null
  /** Optional: E.164 (`+` and 8 to 15 digits). Null: not configured. */
  readonly whatsapp: string | null
  /** Optional: a plain ASCII address. Null: not configured. */
  readonly enquiryEmail: string | null
  /** Optional: an absolute `https:` URL, normalized. Null: not configured. */
  readonly appointmentUrl: string | null
}

export type StoreSettingsField = keyof StoreSettingsValues

export const STORE_SETTINGS_FIELDS: readonly StoreSettingsField[] = Object.freeze(['nameFr', 'nameAr', 'whatsapp', 'enquiryEmail', 'appointmentUrl'])

export const STORE_NAME_MAX = 40
export const ENQUIRY_EMAIL_MAX = 254
export const ENQUIRY_EMAIL_LOCAL_MAX = 64
export const APPOINTMENT_URL_MAX = 500

/**
 * The table's patterns (PostgreSQL ARE and JavaScript read them alike). `forbidden`: C0 and C1 controls, the line and
 * paragraph separators, and the bidirectional embedding, override and isolate controls; NUL cannot be stored at all.
 */
export const STORED_PATTERNS = Object.freeze({
  forbidden: '[\\u0001-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]',
  whatsapp: '^\\+[1-9][0-9]{7,14}$',
  enquiryEmail: '^[A-Za-z0-9_%+-]+(?:\\.[A-Za-z0-9_%+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}$',
  appointmentUrl: '^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})(?::[0-9]{1,5})?/[!-~]*$',
})

const FORBIDDEN = new RegExp(STORED_PATTERNS.forbidden, 'u')
const WHATSAPP = new RegExp(STORED_PATTERNS.whatsapp)
const ENQUIRY_EMAIL = new RegExp(STORED_PATTERNS.enquiryEmail)
const APPOINTMENT_URL = new RegExp(STORED_PATTERNS.appointmentUrl)
/** A host the appointment link may name: dotted DNS labels and a letter (or punycode) top-level label; never an IP address or `localhost`. */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

/** Code points, as PostgreSQL's char_length counts them. */
const length = (value: string) => [...value].length

/** A name as the table stores it: 1 to 40 code points, no leading or trailing space, no forbidden character. */
function storedName(value: unknown): value is string {
  return typeof value === 'string' && length(value) >= 1 && length(value) <= STORE_NAME_MAX && value === value.replace(/^ +| +$/g, '')
    && !value.includes('\u0000') && !FORBIDDEN.test(value)
}

function storedEmail(value: string): boolean {
  return value.length <= ENQUIRY_EMAIL_MAX && value.split('@')[0].length <= ENQUIRY_EMAIL_LOCAL_MAX && ENQUIRY_EMAIL.test(value)
}

/** The table's CHECK constraints, on a plain object of exactly the five fields. */
export function isStoredStoreSettings(value: unknown): value is StoreSettingsValues {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== STORE_SETTINGS_FIELDS.length || !STORE_SETTINGS_FIELDS.every((field) => Object.prototype.hasOwnProperty.call(value, field))) return false
  const v = value as Record<StoreSettingsField, unknown>
  return storedName(v.nameFr)
    && (v.nameAr === null || storedName(v.nameAr))
    && (v.whatsapp === null || (typeof v.whatsapp === 'string' && WHATSAPP.test(v.whatsapp)))
    && (v.enquiryEmail === null || (typeof v.enquiryEmail === 'string' && storedEmail(v.enquiryEmail)))
    && (v.appointmentUrl === null || (typeof v.appointmentUrl === 'string' && v.appointmentUrl.length <= APPOINTMENT_URL_MAX && APPOINTMENT_URL.test(v.appointmentUrl)))
}

/**
 * One contact value in its stored form (the table's rule for that column).
 */
export function isStoredContactValue(field: 'whatsapp' | 'enquiryEmail' | 'appointmentUrl', value: unknown): value is string {
  if (typeof value !== 'string' || value.includes('\u0000') || FORBIDDEN.test(value)) return false
  if (field === 'whatsapp') return WHATSAPP.test(value)
  if (field === 'enquiryEmail') return storedEmail(value)
  return value.length <= APPOINTMENT_URL_MAX && APPOINTMENT_URL.test(value)
}

/** Why a field's input was refused; the form and the route turn these into texts. */
export type StoreSettingsProblem =
  | 'required'
  | 'too-long'
  | 'characters'
  | 'whatsapp-format'
  | 'whatsapp-country-code'
  | 'email-format'
  | 'url-format'
  | 'url-https'
  | 'url-credentials'

export type StoreSettingsValidation =
  | { readonly ok: true; readonly values: StoreSettingsValues }
  | { readonly ok: false; readonly problems: Readonly<Partial<Record<StoreSettingsField, StoreSettingsProblem>>> }

type Cleaned = { readonly value: string | null } | { readonly problem: StoreSettingsProblem }

/** NFC, then trimmed (every Unicode space); an empty value is null. A value that is not a string, null or absent is refused. */
function clean(raw: unknown): Cleaned {
  if (raw === undefined || raw === null) return { value: null }
  if (typeof raw !== 'string') return { problem: 'characters' }
  const value = raw.normalize('NFC').trim()
  return { value: value === '' ? null : value }
}

function name(value: string | null, required: boolean): Cleaned {
  if (value === null) return required ? { problem: 'required' } : { value: null }
  if (value.includes('\u0000') || FORBIDDEN.test(value)) return { problem: 'characters' }
  if (length(value) > STORE_NAME_MAX) return { problem: 'too-long' }
  return { value }
}

/** Digits with spaces, dots, dashes or brackets, after `+` or `00` and the country code; stored as `+` and the digits. */
function whatsapp(value: string | null): Cleaned {
  if (value === null) return { value: null }
  const compact = value.replace(/[ .()-]/g, '')
  if (!/^(?:\+|00)?[0-9]+$/.test(compact)) return { problem: 'whatsapp-format' }
  if (!/^(?:\+|00)/.test(compact)) return { problem: 'whatsapp-country-code' }
  const stored = `+${compact.replace(/^(?:\+|00)/, '')}`
  return WHATSAPP.test(stored) ? { value: stored } : { problem: 'whatsapp-format' }
}

function enquiryEmail(value: string | null): Cleaned {
  if (value === null) return { value: null }
  if (value.length > ENQUIRY_EMAIL_MAX) return { problem: 'too-long' }
  return storedEmail(value) ? { value } : { problem: 'email-format' }
}

/** An absolute `https:` URL without credentials, naming a DNS host; stored as the URL parser normalizes it. Never fetched. */
function appointmentUrl(value: string | null): Cleaned {
  if (value === null) return { value: null }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { problem: /^[a-z][a-z0-9+.-]*:/i.test(value) ? 'url-format' : 'url-https' }
  }
  if (url.protocol !== 'https:') return { problem: 'url-https' }
  if (url.username !== '' || url.password !== '') return { problem: 'url-credentials' }
  if (!HOST.test(url.hostname)) return { problem: 'url-format' }
  const stored = url.href
  if (stored.length > APPOINTMENT_URL_MAX) return { problem: 'too-long' }
  return APPOINTMENT_URL.test(stored) ? { value: stored } : { problem: 'url-format' }
}

/**
 * The owner's input, normalized and checked field by field. `input` is untrusted (a parsed JSON body): an object with
 * the five fields, each a string, null or absent; anything else is refused.
 */
export function validateStoreSettingsInput(input: unknown): StoreSettingsValidation {
  const fields = typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Partial<Record<StoreSettingsField, unknown>> : {}
  const at = (field: StoreSettingsField) => Object.prototype.hasOwnProperty.call(fields, field) ? fields[field] : undefined
  const checks: Record<StoreSettingsField, (value: string | null) => Cleaned> = {
    nameFr: (value) => name(value, true),
    nameAr: (value) => name(value, false),
    whatsapp,
    enquiryEmail,
    appointmentUrl,
  }
  const values: Partial<Record<StoreSettingsField, string | null>> = {}
  const problems: Partial<Record<StoreSettingsField, StoreSettingsProblem>> = {}
  for (const field of STORE_SETTINGS_FIELDS) {
    const cleaned = clean(at(field))
    const checked = 'problem' in cleaned ? cleaned : checks[field](cleaned.value)
    if ('problem' in checked) problems[field] = checked.problem
    else values[field] = checked.value
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) problems.nameFr = 'required'
  if (Object.keys(problems).length > 0) return { ok: false, problems }
  const result = values as StoreSettingsValues
  // Every accepted input meets the stored form; a mismatch is a bug in this module, refused rather than sent.
  if (!isStoredStoreSettings(result)) return { ok: false, problems: { nameFr: 'characters' } }
  return { ok: true, values: result }
}
