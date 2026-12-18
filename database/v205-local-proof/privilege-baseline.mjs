// Disposable security-proof profile. Entries are effective permissions, including PUBLIC.
const managerReads = ['users', 'users_sessions', 'jewelry_products', 'jewelry_products_locales', 'jewelry_products_images', '_jewelry_products_v_version_images', 'store_currency', 'payload_locked_documents_rels', 'payload_migrations', 'payload_locked_documents', '_jewelry_products_v', '_jewelry_products_v_locales', 'djs_test_marker']
// The store settings are public storefront information, read by the storefront like the currency.
const storefrontReads = ['jewelry_products', 'jewelry_products_locales', 'jewelry_products_images', 'jewelry_media', 'jewelry_scenes', 'jewelry_scenes_rels', 'jewelry_collections', 'jewelry_collections_locales', 'store_currency', 'store_settings', 'payload_migrations', 'djs_test_marker']
const rows = (role, kind, objects, privileges) => objects.flatMap((object) => privileges.map((privilege) => `${role}|${kind}|public.${object}|${privilege}`))
export const privilegeBaseline = [
  ...rows('djs_proof_manager', 'table', managerReads, ['SELECT']),
  ...rows('djs_proof_storefront', 'table', storefrontReads, ['SELECT']),
  ...rows('djs_proof_manager', 'table', ['users'], ['INSERT', 'UPDATE']),
  ...rows('djs_proof_manager', 'table', ['users_sessions'], ['INSERT', 'DELETE']),
  ...rows('djs_proof_manager', 'table', ['payload_locked_documents'], ['DELETE']),
  ...rows('djs_proof_manager', 'table', ['_jewelry_products_v', '_jewelry_products_v_locales'], ['INSERT']),
  ...rows('djs_proof_manager', 'column', ['_jewelry_products_v.latest'], ['UPDATE']),
  ...rows('djs_proof_manager', 'sequence', ['_jewelry_products_v_id_seq', '_jewelry_products_v_locales_id_seq'], ['USAGE']),
  'djs_proof_manager|schema|public|USAGE', 'djs_proof_storefront|schema|public|USAGE',
].sort()

export function comparePrivileges(actual) {
  const expected = new Set(privilegeBaseline)
  const observed = new Set(actual)
  return [
    ...[...observed].filter((item) => !expected.has(item)).sort().map((item) => `unexpected: ${item}`),
    ...[...expected].filter((item) => !observed.has(item)).sort().map((item) => `missing: ${item}`),
  ]
}
