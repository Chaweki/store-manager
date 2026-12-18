import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The --v2-* tokens equal the design file's v2-* variables (design-tokens.json),
// components use no undocumented raw colour, and the text and focus colour
// pairs meet WCAG 2.1 AA. The same for the dark values (Sombre, and Système on
// a dark device).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const css = readFileSync(path.join(root, 'src/app/(manager)/manager-v2.css'), 'utf8')
const extracted = JSON.parse(readFileSync(path.join(root, 'src/components/manager/v2/design-tokens.json'), 'utf8')) as {
  variables: Record<string, { type: 'color' | 'number' | 'string'; value: string | number }>
}

const tokenBlock = css.slice(css.indexOf('.manager-body,'), css.indexOf('}', css.indexOf('.manager-body,')) + 1)
const tokensOf = (block: string) => new Map([...block.matchAll(/(--v2-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
const tokens = tokensOf(tokenBlock)

// The dark blocks, for Sombre and for Système on a dark device.
const blockAt = (selector: string) => {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`no block ${selector}`)
  return css.slice(start, css.indexOf('}', start) + 1)
}
const darkBlocks = [blockAt("html[data-manager-theme='dark'] .manager-body,"), blockAt("html[data-manager-theme='system'] .manager-body,")]
const darkExtracted = JSON.parse(readFileSync(path.join(root, 'src/components/manager/v2/design-tokens-dark.json'), 'utf8')) as {
  variables: Record<string, { type: 'color'; value: string }>
}
// Dark-only tokens with no document variable: the danger hover, the colours on the toast (light in dark mode) and the
// shadow colour (black, as v2-ink is light in dark mode).
const darkOnly: Record<string, string> = { 'v2-danger-hover': '#f5aba7', 'v2-toast-success': '#2e6248', 'v2-toast-error': '#9a3236', 'v2-toast-close': '#5c554d', 'v2-toast-action': '#6e5a36', 'v2-shadow-ink': '#000000' }

const fontVariables: Record<string, string> = { 'v2-font-display': '--font-newsreader', 'v2-font-ui': '--font-onest', 'v2-font-ar': '--font-readex' }

describe('V2 tokens', () => {
  it('defines every document variable with its exact value', () => {
    expect(Object.keys(extracted.variables)).toHaveLength(39)
    for (const [name, variable] of Object.entries(extracted.variables)) {
      const value = tokens.get(`--${name}`)
      expect(value, name).toBeDefined()
      if (variable.type === 'color') expect(value?.toLowerCase(), name).toBe(String(variable.value).toLowerCase())
      else if (variable.type === 'number') expect(value, name).toBe(`${variable.value}px`)
      else expect(value, name).toBe(`var(${fontVariables[name]}), '${variable.value}', ${name === 'v2-font-display' ? 'serif' : 'sans-serif'}`)
    }
  })

  it('references only defined tokens; a dark-only token always with its light fallback', () => {
    const used = new Set([...css.matchAll(/var\((--v2-[\w-]+)/g)].map(([, name]) => name))
    for (const name of used) expect(tokens.has(name) || name.slice(2) in darkOnly, name).toBe(true)
    for (const name of Object.keys(darkOnly)) expect(css.includes(`var(--${name})`), name).toBe(false)
  })

  it('gives every colour variable its dark value, the same for Sombre and for Système on a dark device', () => {
    const [explicit, system] = darkBlocks.map(tokensOf)
    expect(Object.fromEntries(system)).toEqual(Object.fromEntries(explicit))
    const colours = Object.entries(extracted.variables).filter(([, variable]) => variable.type === 'color').map(([name]) => name)
    expect(Object.keys(darkExtracted.variables).sort()).toEqual(colours.sort())
    const expected = { ...Object.fromEntries(Object.entries(darkExtracted.variables).map(([name, variable]) => [`--${name}`, variable.value.toLowerCase()])), ...Object.fromEntries(Object.entries(darkOnly).map(([name, value]) => [`--${name}`, value])) }
    expect(Object.fromEntries(explicit)).toEqual(expected)
  })

  it('uses raw colours outside the token block only where the design has no token', () => {
    const rest = darkBlocks.reduce((text, block) => text.replace(block, ''), css.replace(tokenBlock, ''))
    const raw = new Set([...rest.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(([hex]) => hex.toLowerCase()))
    // The design's literal colours: the danger hover override, the toast icon fills and the toast close icon.
    expect([...raw].sort()).toEqual(['#842a2e', '#9fc8ae', '#cfc6b8', '#f1a5a8'])
  })
})

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(foreground: string, background: string) {
  const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}

const colour = (name: string) => (name.startsWith('#') ? name : String(extracted.variables[name].value))

// [foreground, background, minimum, where it occurs]
const contrastPairs: [string, string, number, string][] = [
  ['v2-ink', 'v2-canvas', 4.5, 'Page text on the application background'],
  ['v2-ink', 'v2-surface', 4.5, 'Text in panels, fields, menus, dialogs'],
  ['v2-ink-2', 'v2-surface', 4.5, 'Secondary text, help text, ghost button'],
  ['v2-ink-2', 'v2-canvas', 4.5, '"À venir" badge text on the canvas'],
  ['v2-ink-3', 'v2-surface', 4.5, 'Placeholder, counter, menu hint, captions'],
  ['v2-ink', 'v2-surface-2', 4.5, 'Hovered secondary/ghost button, menu item'],
  ['v2-ink-2', 'v2-surface-2', 4.5, 'Tag, segmented option, illustrative badge, saving status'],
  ['v2-on-ink', 'v2-ink', 4.5, 'Primary button, toast text'],
  ['v2-on-ink', 'v2-ink-hover', 4.5, 'Hovered primary button'],
  ['v2-on-ink', 'v2-danger', 4.5, 'Danger button'],
  ['v2-on-ink', '#842A2E', 4.5, 'Hovered danger button'],
  ['v2-gold-soft', 'v2-ink', 4.5, 'Toast action'],
  ['v2-success', 'v2-success-wash', 4.5, 'Publié badge, saved status'],
  ['v2-ink-2', 'v2-neutral-wash', 4.5, 'Brouillon badge'],
  ['v2-warning', 'v2-warning-wash', 4.5, 'À compléter badge, unsaved and offline status'],
  ['v2-danger', 'v2-danger-wash', 4.5, 'Échec badge, failed status'],
  ['v2-info', 'v2-info-wash', 4.5, 'Contrat en attente badge, conflict status'],
  ['v2-gold', 'v2-gold-wash', 4.5, 'Direction approuvée badge'],
  ['v2-gold', 'v2-surface', 4.5, 'Jalon futur badge text'],
  ['v2-danger', 'v2-surface', 4.5, 'Field error message, danger menu item'],
  ['v2-ink-2', 'v2-info-wash', 4.5, 'Info alert text'],
  ['v2-ink-2', 'v2-warning-wash', 4.5, 'Warning alert text'],
  ['v2-ink-2', 'v2-danger-wash', 4.5, 'Danger alert text'],
  ['v2-ink-2', 'v2-success-wash', 4.5, 'Success alert text'],
  ['v2-gold', 'v2-canvas', 3, 'Focus ring on the canvas'],
  ['v2-gold', 'v2-surface', 3, 'Focus ring and focused field border on a panel'],
  ['v2-gold', 'v2-surface-2', 3, 'Focus ring on a recessed area'],
  ['v2-gold-soft', 'v2-ink', 3, 'Focus ring inside a toast'],
  ['v2-line-strong', 'v2-surface', 3, 'Field, checkbox and radio borders'],
  ['v2-danger', 'v2-surface', 3, 'Field error border'],
  ['v2-ink', 'v2-surface', 3, 'Checked checkbox and selected choice'],
  ['#9FC8AE', 'v2-ink', 3, 'Toast success icon'],
  ['#F1A5A8', 'v2-ink', 3, 'Toast error icon'],
  ['#CFC6B8', 'v2-ink', 3, 'Toast close icon'],
]

describe('V2 colour contrast (WCAG 2.1 AA)', () => {
  it.each(contrastPairs)('%s on %s ≥ %s:1 (%s)', (foreground, background, minimum) => {
    expect(contrast(colour(foreground), colour(background))).toBeGreaterThanOrEqual(minimum)
  })
})

// The same pairs in dark mode, where the literal colours become their dark-only tokens.
const darkColour = (name: string) => (name.startsWith('#') ? name : name in darkOnly ? darkOnly[name] : darkExtracted.variables[name].value)
const darkSubstitutes: Record<string, string> = { '#842A2E': 'v2-danger-hover', '#9FC8AE': 'v2-toast-success', '#F1A5A8': 'v2-toast-error', '#CFC6B8': 'v2-toast-close' }
const darkPairs = contrastPairs.map(([foreground, background, minimum, where]): [string, string, number, string] =>
  [where === 'Toast action' ? 'v2-toast-action' : darkSubstitutes[foreground] ?? foreground, darkSubstitutes[background] ?? background, minimum, where])

describe('V2 dark colour contrast (WCAG 2.1 AA)', () => {
  it.each(darkPairs)('%s on %s ≥ %s:1 (%s)', (foreground, background, minimum) => {
    expect(contrast(darkColour(foreground), darkColour(background))).toBeGreaterThanOrEqual(minimum)
  })
})
