import { readMediaLibrary, type NativeReadSession } from '@/cms/native-reads'
import type { PhotoReference, PhotoState } from '@/cms/media-usage-model'

export type LibraryPhoto = {
  id: number
  filename: string
  createdAt: string
  width: number | null
  height: number | null
  owner: number | null
  state: PhotoState
  references: PhotoReference[]
  productNames: Record<number, string>
}

/**
 * The Photothèque, natively (src/cms/native-reads.ts, `readOwnerMediaLibraryNative`): the photos, uses, deletions,
 * names and states in one statement, with the public flag of the native `/jewelry-media/<id>` route (its environment facts and first-photo rule), on this request's clock.
 */
export async function loadManagerMediaNative(session: NativeReadSession): Promise<LibraryPhoto[]> {
  return readMediaLibrary(session, new Date())
}

// The former Payload read (`loadManagerMedia`) is gone, so this runtime module imports no Payload catalogue or
// configuration.
