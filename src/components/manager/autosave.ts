// When the product editor saves by itself, and on which rules: 1.5 s after the last change, one save in flight, invalid
// fields stay unsaved and visible, never while offline, never "saved" before the server confirms. Pure: the editor's
// hooks (useAutosave.ts) run the timers.

/** The quiet time after the last change before a save. */
export const AUTOSAVE_DELAY_MS = 1500
/** The wait before resending an unconfirmed save, exactly as it was sent. */
export const AUTOSAVE_RETRY_DELAY_MS = 3000
/** How many times an unconfirmed save is resent by itself before the owner is asked to check it. */
export const AUTOSAVE_RETRY_LIMIT = 3

export type AutosaveConditions = {
  /** The form's controls exist (after hydration). */
  readonly ready: boolean
  /** Only a product that exists saves by itself; a new one is created by the owner's save or by leaving Détails. */
  readonly productExists: boolean
  readonly dirty: boolean
  /** The draft rules hold: an invalid field stays unsaved and visible. */
  readonly valid: boolean
  /** A save is in flight: one at a time. */
  readonly busy: boolean
  /** Writes pause while offline. */
  readonly online: boolean
  /** Another tab saved first; nothing more is saved until the owner chooses. */
  readonly conflict: boolean
  /** An unconfirmed save waits: only its exact resend may go. */
  readonly unconfirmed: boolean
  /** A photo is still uploading: only confirmed photos are attached. */
  readonly uploading: boolean
  /** The owner left or discarded the form. */
  readonly discarded: boolean
}

/** True when a change should be saved after the quiet time. */
export function autosaveDue(state: AutosaveConditions): boolean {
  return state.ready && state.productExists && state.dirty && state.valid && !state.busy && state.online && !state.conflict && !state.unconfirmed && !state.uploading && !state.discarded
}

/** True when the unconfirmed save should be resent by itself (online, nothing in flight, attempts left). */
export function resendDue(state: { readonly unconfirmed: boolean; readonly attempts: number; readonly busy: boolean; readonly online: boolean; readonly conflict: boolean; readonly discarded: boolean }): boolean {
  return state.unconfirmed && state.attempts < AUTOSAVE_RETRY_LIMIT && !state.busy && state.online && !state.conflict && !state.discarded
}
