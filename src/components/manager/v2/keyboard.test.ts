import { describe, expect, it } from 'vitest'

import { menuKeyTarget, trapFocusIndex, trapFocusIndexFrom } from './keyboard'

describe('menuKeyTarget', () => {
  it('moves down and up with wrap-around', () => {
    expect(menuKeyTarget('ArrowDown', 0, 6)).toBe(1)
    expect(menuKeyTarget('ArrowDown', 5, 6)).toBe(0)
    expect(menuKeyTarget('ArrowUp', 0, 6)).toBe(5)
    expect(menuKeyTarget('ArrowUp', 3, 6)).toBe(2)
  })

  it('jumps to the first and last item with Home and End', () => {
    expect(menuKeyTarget('Home', 4, 6)).toBe(0)
    expect(menuKeyTarget('End', 1, 6)).toBe(5)
  })

  it('starts from the ends when no item is active', () => {
    expect(menuKeyTarget('ArrowDown', -1, 6)).toBe(0)
    expect(menuKeyTarget('ArrowUp', -1, 6)).toBe(5)
  })

  it('ignores other keys and empty menus', () => {
    expect(menuKeyTarget('Enter', 2, 6)).toBeNull()
    expect(menuKeyTarget('a', 2, 6)).toBeNull()
    expect(menuKeyTarget('ArrowDown', 0, 0)).toBeNull()
  })
})

describe('trapFocusIndex', () => {
  it('wraps Tab from the last element to the first', () => {
    expect(trapFocusIndex(2, 3, false)).toBe(0)
    expect(trapFocusIndex(1, 3, false)).toBeNull()
  })

  it('wraps Shift+Tab from the first element to the last', () => {
    expect(trapFocusIndex(0, 3, true)).toBe(2)
    expect(trapFocusIndex(2, 3, true)).toBeNull()
  })

  it('brings focus back inside when it is elsewhere', () => {
    expect(trapFocusIndex(-1, 3, false)).toBe(0)
    expect(trapFocusIndex(-1, 3, true)).toBe(2)
  })

  it('keeps a single element focused and does nothing without elements', () => {
    expect(trapFocusIndex(0, 1, false)).toBe(0)
    expect(trapFocusIndex(0, 1, true)).toBe(0)
    expect(trapFocusIndex(-1, 0, false)).toBeNull()
  })
})

describe('trapFocusIndexFrom', () => {
  it('moves Tab on from an element that is not a stop, to the next stop after it', () => {
    // An alert between the 2nd and 3rd of five stops: Tab goes to the 3rd, Shift+Tab to the 2nd.
    expect(trapFocusIndexFrom(2, 5, false)).toBe(2)
    expect(trapFocusIndexFrom(2, 5, true)).toBe(1)
  })

  it('wraps at either end', () => {
    expect(trapFocusIndexFrom(5, 5, false)).toBe(0)
    expect(trapFocusIndexFrom(0, 5, true)).toBe(4)
    expect(trapFocusIndexFrom(0, 5, false)).toBe(0)
  })

  it('does nothing without stops', () => {
    expect(trapFocusIndexFrom(0, 0, false)).toBeNull()
  })
})
