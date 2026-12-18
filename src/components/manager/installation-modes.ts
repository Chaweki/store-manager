export function installationModes(env: Record<string, string | undefined>) {
  const catalog = env.DJS_PUBLIC_CATALOG_ENABLED
  const source = env.DJS_CATALOG_SOURCE
  const storage = env.DJS_MEDIA_STORAGE
  return {
    catalog: catalog === 'true' ? 'Activé' : catalog === 'false' ? 'Désactivé' : catalog == null || catalog === '' ? 'Désactivé (par défaut)' : 'Désactivé · valeur non reconnue',
    source: source === 'fixture' ? 'Données de démonstration' : source === 'cms' ? 'CMS' : source == null || source === '' ? 'CMS (par défaut)' : 'Valeur non reconnue · repli CMS',
    storage: storage === 'local' ? 'Local' : storage == null || storage === '' ? 'Non configuré' : 'Valeur non reconnue',
  }
}
