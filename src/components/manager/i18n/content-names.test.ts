import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement, type ReactElement } from 'react'
import ts from 'typescript'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => '/manager' }))

import type { CollectionSummary } from '@/lib/manager-collections'
import { CollectionCards, CollectionTable } from '../CollectionList'
import { ProductCards, ProductTable, type ListProduct } from '../ProductList'
import { ManagerLanguageProvider } from '../useManagerLanguage'
import { arabicOf, translateText } from './translate'
import { T } from './T'

// Store content that reads like an interface text is shown as entered in Arabic, never translated.
// Each name below is a catalogued interface message, so a translation would show its Arabic instead.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const inArabic = (node: ReactElement) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'ar' }, node))
const NAMES = ['Produits', 'Brouillons', 'Collections', 'Bijou publié', 'Photo 12'] as const
const now = new Date('2026-11-20T12:00:00Z')

const product = (id: number, name: string): ListProduct => ({ id, name, slug: `bijou-${id}`, collection: 7, status: { kind: 'draft', missing: 0 }, updatedAt: '2026-11-20T10:00:00Z' })

describe('store content in Arabic', () => {
  it('uses names that the catalogue would translate', () => {
    for (const name of NAMES.slice(0, 4)) expect(arabicOf(name), name).not.toBeNull()
  })

  it('shows product and collection names as entered in the product list and cards', () => {
    const products = NAMES.map((name, index) => product(index + 1, name))
    // A collection named « Paramètres »: the product list used to show collection names through <T>, which translated it.
    const collectionOf = () => 'Paramètres'
    for (const html of [inArabic(createElement(ProductTable, { products, collectionOf, sort: 'recent', now })), inArabic(createElement(ProductCards, { products, collectionOf, now }))]) {
      for (const name of [...NAMES, 'Paramètres']) expect(html, name).toContain(`<bdi lang="fr">${name}</bdi>`)
      for (const name of ['Produits', 'Paramètres']) expect(html, name).not.toContain(arabicOf(name)!)
    }
  })

  it('shows collection names as entered in the collection list and cards', () => {
    const collection = (id: number, nameFr: string): CollectionSummary => ({ id, nameFr, nameAr: 'خواتم', stableId: `c-${id}`, published: true, updatedAt: '2026-11-20T10:00:00Z', products: [], publishedCount: 0, historyCount: 0, inUse: false } as unknown as CollectionSummary)
    const collections = NAMES.map((name, index) => collection(index + 1, name))
    for (const html of [inArabic(createElement(CollectionTable, { collections, now })), inArabic(createElement(CollectionCards, { collections }))]) {
      for (const name of NAMES) expect(html, name).toContain(`<bdi lang="fr">${name}</bdi>`)
      expect(html).toContain('<bdi lang="ar">خواتم</bdi>')
    }
  })

  it('marks every breadcrumb and settings row that shows store data as content', () => {
    // A breadcrumb whose label is not written in the code (a product or collection name), and a settings row whose
    // value comes from the store's data or the session, must carry `content`, or <T> would translate it.
    const unmarked: string[] = []
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path.join(dir, entry.name)] : [])
    for (const file of walk(path.join(root, 'src/app/(manager)'))) {
      const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      const visit = (node: ts.Node) => {
        if (ts.isObjectLiteralExpression(node)) {
          const props = new Map(node.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(sf), p.initializer]))
          const label = props.get('label'), value = props.get('value')
          let owner: ts.Node | undefined = node.parent
          while (owner && !ts.isJsxAttribute(owner) && !ts.isVariableDeclaration(owner) && !ts.isSourceFile(owner)) owner = owner.parent
          const inBreadcrumbs = !!owner && (ts.isJsxAttribute(owner) || ts.isVariableDeclaration(owner)) && owner.name.getText(sf) === 'breadcrumbs'
          // section[1]: the settings section's title, from the page's own list of sections (interface text).
          const crumb = label && !props.has('value') && !ts.isStringLiteral(label) && label.getText(sf) !== 'section[1]' && inBreadcrumbs
          // A value that chooses between interface texts (store.isFictional ? 'Boutique fictive…' : 'Boutique') is not data.
          const interfaceChoice = value && ts.isConditionalExpression(value) && ts.isStringLiteral(value.whenTrue) && ts.isStringLiteral(value.whenFalse)
          const row = value && props.has('source') && !interfaceChoice && /\b(store|session|contact|scene)\./.test(value.getText(sf))
          if ((crumb || row) && !props.has('content')) unmarked.push(`${path.relative(root, file)}: ${node.getText(sf).slice(0, 80)}`)
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
    }
    expect(unmarked).toEqual([])
  })

  it('keeps a name inside a built sentence and a ts() value as entered', () => {
    expect(inArabic(createElement(T, null, 'Supprimer « Produits » ?'))).toContain('Produits')
    expect(translateText('ar', 'Compléter {0}', ['Brouillons'])).toContain('Brouillons')
    expect(translateText('ar', 'Actions pour Collections')).toContain('Collections')
  })
})
