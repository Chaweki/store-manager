// The stored-file check of a draft save's new photos, in the writer, between
// djs_product_draft_photo_files and djs_product_save_draft (020,
// database/v3/profile/06-020-draft-move.sql), inside the operation's
// transaction while it holds 207209 (`fileIsThere` below):
// - the checker is injected (`MediaFileCheck`); without one, a photo that needs
//   a check is refused as 'product-photo-storage-unavailable' (fail closed);
// - every check of one save shares one 5 s budget (FILE_CHECK_BUDGET_MS), on a
//   monotonic clock, each wait capped at the budget. A check unanswered when
//   it runs out is refused the same way; its AbortSignal is aborted and its late
//   answer or rejection is ignored. The refusal ends the transaction (the
//   runner rolls back and releases its connection), so a stalled store cannot
//   hold 207209;
// - a throw, a rejection or an answer that is not a boolean is
//   'product-photo-storage-unavailable'; `false` is 'product-photo-unavailable';
// - the save then receives, per confirmed photo, the sha256 of the file name
//   checked, and requires it to equal the sha256 of the name it reads under the
//   photo's row lock. That binds the confirmation to the name; it does not
//   prove a check happened (this module is what checks);
// - the checker is called as a plain function, without `this`.
// No file name ever reaches an error or an answer.
import { createHash } from 'node:crypto'

import { WriterContractError, type WriterRow } from '../product-operations'

/**
 * True when the stored file exists; false when storage answers that it does not; throws when storage cannot answer.
 * `signal` is aborted when the save stops waiting for the answer (the budget ran out).
 */
export type MediaFileCheck = (filename: string, options: { readonly signal: AbortSignal }) => Promise<boolean>

/** The time all the file checks of one save may take together, held under 207209. */
export const FILE_CHECK_BUDGET_MS = 5_000

/**
 * A rule refusal decided in the writer, with the editor functions' DJ006 shape, so the runner answers it as a 409 with
 * its reason (`answerForFailure`). The message is the reason code only.
 */
export class DraftRefusal extends Error {
  readonly code = 'DJ006'
  constructor(reason: 'product-photo-unavailable' | 'product-photo-storage-unavailable') {
    super(reason)
  }
}

/** One photo djs_product_draft_photo_files asks the writer to check; `last`: the save refuses after this file. */
export type PhotoFile = { readonly media: number; readonly filename: string; readonly last: boolean }

const isRowId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647

/** The rows of djs_product_draft_photo_files, checked: distinct photos, a non-empty file name, `last` on the final row only. */
export function photoFilesOf(rows: readonly WriterRow[]): PhotoFile[] {
  const seen = new Set<number>()
  return rows.map((row, index) => {
    const { media_id: media, media_filename: filename, stop_after: last } = row
    if (!isRowId(media) || seen.has(media) || typeof filename !== 'string' || filename === '' || typeof last !== 'boolean' || (last && index !== rows.length - 1)) throw new WriterContractError()
    seen.add(media)
    return Object.freeze({ media, filename, last })
  })
}

/** The hex sha256 of a file name (UTF-8), as the save compares it. */
export function fileDigest(filename: string): string {
  return createHash('sha256').update(filename, 'utf8').digest('hex')
}

export type ConfirmedFiles = { readonly media: number[]; readonly files: string[] }

/** The deadline shared by the file checks of one save (`now()` time); set when the first check starts. */
type CheckBudget = { deadline: number | null }

const OUT_OF_TIME = Symbol('file check out of time')

/** One check, raced against what is left of the save's budget; the timer is cleared on every path. */
async function fileIsThere(fileExists: MediaFileCheck | null, filename: string, budget: CheckBudget, now: () => number, budgetMs: number): Promise<boolean> {
  if (typeof fileExists !== 'function') throw new DraftRefusal('product-photo-storage-unavailable')
  // A monotonic clock: a wall-clock step backwards cannot extend the budget. Capped at the budget all the same.
  budget.deadline ??= now() + budgetMs
  const remaining = Math.min(budget.deadline - now(), budgetMs)
  if (remaining <= 0) throw new DraftRefusal('product-photo-storage-unavailable')
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let answer: unknown
  try {
    const check = new Promise<unknown>((resolve) => resolve(fileExists(filename, { signal: controller.signal })))
    // A late rejection, after the budget, must not surface as an unhandled rejection.
    check.catch(() => undefined)
    answer = await Promise.race([check, new Promise<typeof OUT_OF_TIME>((resolve) => { timer = setTimeout(() => resolve(OUT_OF_TIME), remaining) })])
  } catch {
    throw new DraftRefusal('product-photo-storage-unavailable')
  } finally {
    clearTimeout(timer)
  }
  if (answer === OUT_OF_TIME) {
    controller.abort()
    throw new DraftRefusal('product-photo-storage-unavailable')
  }
  if (typeof answer !== 'boolean') throw new DraftRefusal('product-photo-storage-unavailable')
  return answer
}

/**
 * Checks the files in list order, as the reference does at each new photo: storage unavailable or out of budget
 * refuses as 'product-photo-storage-unavailable'; a missing file refuses as 'product-photo-unavailable'; after a
 * `last` row the save refuses on its own. Returns the confirmed photos and the digests of their file names.
 */
export async function confirmPhotoFiles(files: readonly PhotoFile[], fileExists: MediaFileCheck | null, options: { readonly now?: () => number; readonly budgetMs?: number } = {}): Promise<ConfirmedFiles> {
  const now = options.now ?? (() => performance.now())
  const budgetMs = options.budgetMs ?? FILE_CHECK_BUDGET_MS
  const budget: CheckBudget = { deadline: null }
  const confirmed: ConfirmedFiles = { media: [], files: [] }
  for (const file of files) {
    if (!(await fileIsThere(fileExists, file.filename, budget, now, budgetMs))) throw new DraftRefusal('product-photo-unavailable')
    confirmed.media.push(file.media)
    confirmed.files.push(fileDigest(file.filename))
    if (file.last) break
  }
  return confirmed
}
