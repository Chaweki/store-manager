import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { SESSION_LIFETIME_SECONDS } from '@/server/auth/policy'

import glyphs from './v2/icon-glyphs.json'
import { bottomBarDestinations, dashboardDestination, destinationGroups, plusSheetDestinations, plusSheetGroups, sectionDestinations, sessionNote, storefrontDestination, type Destination } from './shell-navigation'

// The navigation tree shared by the sidebar, the drawer, the bottom bar and the Plus sheet: every destination links a page
// that exists.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const labels = (items: Destination[]) => items.map((item) => item.label)
const everyDestination = [dashboardDestination, ...destinationGroups.flatMap((group) => group.items), storefrontDestination, ...bottomBarDestinations, ...plusSheetDestinations]

describe('Manager navigation tree', () => {
  it('groups the sidebar into catalogue, pricing and store settings', () => {
    expect(dashboardDestination.label).toBe('Tableau de bord')
    expect(destinationGroups.map((group) => [group.label, labels(group.items)])).toEqual([
      ['Catalogue', ['Produits', 'Collections', 'Photothèque']],
      ['Prix et or', ['Prix', 'Cours de l’or', 'Taux de change', 'Arrondi des prix']],
      ['Boutique', ['Paramètres']],
    ])
  })

  it('splits the mobile destinations between the bottom bar and the Plus sheet', () => {
    expect(labels(bottomBarDestinations)).toEqual(['Accueil', 'Produits', 'Collections', 'Photos'])
    expect(plusSheetGroups.map((group) => group.label)).toEqual(['Prix et or', 'Boutique'])
    expect(labels(plusSheetDestinations)).toEqual(['Prix', 'Cours de l’or', 'Taux de change', 'Arrondi des prix', 'Paramètres'])
  })

  it('links every destination to a route that exists', () => {
    const linked = new Map(everyDestination.map((item) => [item.label, item.href]))
    expect([...linked]).toEqual([['Tableau de bord', '/manager/dashboard'], ['Produits', '/manager'], ['Collections', '/manager/collections'], ['Photothèque', '/manager/photos'], ['Prix', '/manager/pricing'], ['Cours de l’or', '/manager/gold-rates'], ['Taux de change', '/manager/exchange-rates'], ['Arrondi des prix', '/manager/price-rounding'], ['Paramètres', '/manager/settings'], ['Voir la vitrine', '/fr'], ['Accueil', '/manager/dashboard'], ['Photos', '/manager/photos']])
  })

  it('gives every group a unique ASCII id, usable in aria-labelledby', () => {
    const ids = destinationGroups.map((group) => group.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]*$/)
  })

  it('marks the two new pages as their own sections', () => {
    expect(sectionDestinations['exchange-rates'].href).toBe('/manager/exchange-rates')
    expect(sectionDestinations['price-rounding'].href).toBe('/manager/price-rounding')
  })

  it('draws every destination with a glyph from the icon set', () => {
    for (const item of everyDestination) expect(Object.keys(glyphs), item.label).toContain(item.icon)
  })

  it('states the session length that the native authentication policy enforces', () => {
    // The authentication policy (src/server/auth/policy.ts) enforces it.
    expect(SESSION_LIFETIME_SECONDS).toBe(8 * 60 * 60)
    expect(sessionNote.detail).toBe(`Session de ${SESSION_LIFETIME_SECONDS / 3600} h`)
  })
})

describe('Manager shell stylesheet', () => {
  const css = readFileSync(path.join(root, 'src/app/(manager)/manager-v2-shell.css'), 'utf8')
  const tokens = readFileSync(path.join(root, 'src/app/(manager)/manager-v2.css'), 'utf8')
  const defined = new Set([...tokens.matchAll(/(--v2-[\w-]+):/g)].map(([, name]) => name))

  it('references only defined --v2-* tokens', () => {
    const used = new Set([...css.matchAll(/var\((--v2-[\w-]+)/g)].map(([, name]) => name))
    expect(used.size).toBeGreaterThan(20)
    for (const name of used) expect(defined.has(name), name).toBe(true)
  })

  it('uses no raw colour; only forced-colours mode names system colours', () => {
    expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi)).toBeNull()
    const forced = css.slice(css.indexOf('@media (forced-colors:active)'), css.indexOf('/* ---- Motion'))
    const outside = css.replace(forced, '')
    expect(outside.match(/\b(Canvas|CanvasText|Highlight|HighlightText|GrayText)\b/g)).toBeNull()
  })
})
