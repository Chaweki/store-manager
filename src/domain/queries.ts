import type { MediaAsset, PublicCollection, Scene, StoreCatalog } from './types'

// Read helpers over a catalogue. They take the catalogue as an argument so the
// same presentation can serve another boutique's data.

export function sceneById(catalog: StoreCatalog, id: string): Scene | undefined {
  return catalog.scenes.find((s) => s.id === id)
}

/** A published collection the shop shows, by its key. */
export function publicCollectionById(catalog: StoreCatalog, id: string): PublicCollection | undefined {
  return catalog.publicCollections?.find((c) => c.id === id)
}

export function mediaById(catalog: StoreCatalog, id: string): MediaAsset | undefined {
  return catalog.media.find((m) => m.id === id)
}
