import { describe, expect, it } from 'vitest'
import { installationModes } from './installation-modes'

describe('installation mode labels', () => {
  it('reports supported values and missing defaults', () => {
    expect(installationModes({})).toEqual({ catalog: 'Désactivé (par défaut)', source: 'CMS (par défaut)', storage: 'Non configuré' })
    expect(installationModes({ DJS_PUBLIC_CATALOG_ENABLED: 'true', DJS_CATALOG_SOURCE: 'fixture', DJS_MEDIA_STORAGE: 'local' })).toEqual({ catalog: 'Activé', source: 'Données de démonstration', storage: 'Local' })
    expect(installationModes({ DJS_PUBLIC_CATALOG_ENABLED: 'false', DJS_CATALOG_SOURCE: 'cms' })).toEqual({ catalog: 'Désactivé', source: 'CMS', storage: 'Non configuré' })
    // Photos are stored on the local disk only (src/cms/media-storage.ts refuses any other backend): another value is unrecognized.
    for (const other of ['s3', 'supabase']) expect(installationModes({ DJS_MEDIA_STORAGE: other }).storage).toBe('Valeur non reconnue')
  })
  it('flags unexpected values without displaying their contents', () => {
    const unexpected = 'private-unexpected-value'
    const modes = installationModes({ DJS_PUBLIC_CATALOG_ENABLED: unexpected, DJS_CATALOG_SOURCE: unexpected, DJS_MEDIA_STORAGE: unexpected })
    expect(modes).toEqual({ catalog: 'Désactivé · valeur non reconnue', source: 'Valeur non reconnue · repli CMS', storage: 'Valeur non reconnue' })
    expect(JSON.stringify(modes)).not.toContain(unexpected)
  })
})
