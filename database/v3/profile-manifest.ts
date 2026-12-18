// The database profile's fixed names: its roles, the files the verifier and the later files refer to, and the manifest's
// shape. The profile's SQL files (database/v3/profile/) are committed as generated, each hash-checked against
// manifest.json before it is installed; the generator that produced them is not part of this repository.

/** Every role the profile creates, in no particular order. All are new: the profile installs on a fresh cluster. */
export const V3_ROLES = [
  'djs_v3_manager', 'djs_v3_storefront', 'djs_v3_authority', 'djs_product_editor', 'djs_draft_creator',
  'djs_runtime_auth', 'djs_runtime_collections', 'djs_runtime_media', 'djs_runtime_currency',
] as const
/** Every role of the complete profile: V3_ROLES, file 17's media gate and file 19's pricing role. */
export const V3_PROFILE_ROLES = [...V3_ROLES, 'djs_v3_media_gate', 'djs_runtime_pricing'] as const

/** The storefront's public views (security barrier, published rows only). */
export const STOREFRONT_FILE = '14-storefront-confidentiality.sql'
/** Every application function pins its search_path; right after the storefront's views. */
export const SEARCH_PATH_FILE = '15-search-path-hardening.sql'
/** The Manager's single-use draft nonce shared by every instance. */
export const DRAFT_NONCE_FILE = '16-draft-nonces.sql'
/** The media storage gate (schema djs_storage). */
export const MEDIA_GATE_FILE = '17-media-storage-gate.sql'
/** The Manager storage identity's deletion boundary. */
export const MEDIA_DELETE_GATE_FILE = '18-media-delete-gate.sql'
/** Multi-currency gold pricing: rate sources, exchange rates, store rules and the pricing hold. */
export const R29_FILE = '19-r29-multi-currency.sql'
/** Homepage storage and each product's first publication (the homepage editor itself is not part of this repository). */
export const HOMEPAGE_FILE = '20-homepage.sql'
/** The published collections in the storefront's collections view. */
export const PUBLIC_COLLECTIONS_FILE = '21-public-collections.sql'

/** The profile's manifest (database/v3/profile/). */
export const PROFILE_MANIFESTS = Object.freeze({ local: 'manifest.json' } as const)
export type ProfileProvider = keyof typeof PROFILE_MANIFESTS

export type ProfileFile = { position: number; file: string; source: string; sha256: string; text: string }
export type Manifest = {
  generator: string
  files: Array<Omit<ProfileFile, 'text'>>
  verbatim: Array<{ name: string; from: string }>
  replaced: Array<{ name: string; from: string; how: string }>
  skipped: Array<{ name: string; from: string; why: string }>
}
