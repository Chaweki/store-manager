// Pure keyboard rules shared by Dialog and Menu, kept free of the DOM so
// keyboard.test.ts can check them under Vitest's node environment.

/** Menu-button pattern: the item index a key moves to, or null when the key is not a move. */
export function menuKeyTarget(key: string, current: number, count: number): number | null {
  if (count <= 0) return null
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % count
  if (key === 'ArrowUp') return current < 0 ? count - 1 : (current - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

/** Tab containment: the index to focus instead of the browser's default, or null to let Tab proceed. */
export function trapFocusIndex(current: number, count: number, backwards: boolean): number | null {
  if (count <= 0) return null
  if (current < 0) return backwards ? count - 1 : 0
  if (backwards) return current === 0 ? count - 1 : null
  return current === count - 1 ? 0 : null
}

/**
 * Tab containment from an element inside the dialog that is not one of its stops (an alert given the focus, tabIndex -1),
 * with `before` stops ahead of it in the document: the next stop after it, or the one before it, wrapping at either end.
 * Sending it to the first stop instead left forward Tab looping between « Fermer » and the
 * « Détails » summary, never back to the fields.
 */
export function trapFocusIndexFrom(before: number, count: number, backwards: boolean): number | null {
  if (count <= 0) return null
  if (backwards) return before > 0 ? before - 1 : count - 1
  return before < count ? before : 0
}
