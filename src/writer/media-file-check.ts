// The writer's stored-file check for a draft save's new photos
// (operations/draft-files.ts `MediaFileCheck`), over the media store the
// Manager already uses (src/cms/media-storage.ts `mediaObjectExists`, the same
// check Payload's photo rules made in src/cms/product-photos.ts). LOCAL/TEST
// ONLY, like the rest of src/writer.
//
// The file name comes from the database (djs_product_draft_photo_files), never
// from a request. A name that could leave the media folder or name a key
// prefix is refused as "storage cannot answer" (fail closed), so the save
// refuses 'product-photo-storage-unavailable'. The budget and the abort are
// draft-files.ts's: an answer that arrives after the budget is ignored.
import { mediaObjectExists } from '../cms/media-storage'
import type { MediaFileCheck } from './operations/draft-files'

/** A stored file name: one path segment, no control character, at most 255 characters. */
const SAFE_NAME = /^(?!\.{1,2}$)[^/\\\u0000-\u001f\u007f]{1,255}$/

export function mediaFileCheck(exists: (filename: string) => Promise<boolean> = mediaObjectExists): MediaFileCheck {
  return async (filename, { signal }) => {
    if (typeof filename !== 'string' || !SAFE_NAME.test(filename)) throw new Error('Unsupported media file name')
    if (signal.aborted) throw new Error('Media file check aborted')
    return exists(filename)
  }
}
