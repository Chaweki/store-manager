// Found in a real browser: a template may use one value twice (« Palier de la boutique : {0}. … multiple de {0} … »,
// CalculatedPriceDraftEditorV2): each part of the rendered text needs its own React key, or the client logs « Encountered
// two children with the same key » and may drop one of the two values on an update.
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ManagerLanguageProvider } from '../useManagerLanguage'
import { T } from './T'

function keysOf(props: Parameters<typeof T>[0], language: 'fr' | 'ar'): { keys: (string | null)[]; html: string } {
  let rendered: ReactNode = null
  function Probe() { rendered = T(props); return createElement('p', null, rendered) }
  const html = renderToStaticMarkup(createElement(ManagerLanguageProvider, { language }, createElement(Probe)))
  const outer = rendered as unknown as ReactElement<{ children: ReactNode }>
  const children = outer.props.children
  const parts = (Array.isArray(children) ? children : [children]) as ReactNode[]
  return { keys: parts.map((part) => (isValidElement(part) ? part.key : null)), html }
}

describe('T · a value used twice in one template', () => {
  it('gives every part its own key and prints the value twice, in French', () => {
    const { keys, html } = keysOf({ m: 'Palier de la boutique : {0}. Le prix TTC sera arrondi au multiple de {0} le plus proche.', v0: '100 DZD' }, 'fr')
    expect(keys.length).toBe(5)
    expect(new Set(keys).size).toBe(keys.length)
    expect(html.match(/100 DZD/g)).toHaveLength(2)
  })

  it('does the same in the Arabic translation', () => {
    const { keys, html } = keysOf({ m: 'Palier de la boutique : {0}. Le prix TTC sera arrondi au multiple de {0} le plus proche.', v0: '100 DZD' }, 'ar')
    expect(keys.length).toBeGreaterThanOrEqual(3)
    expect(new Set(keys).size).toBe(keys.length)
    expect(html.match(/100 DZD/g)).toHaveLength(2)
  })

  it('does the same in a French text shown untranslated in the Arabic interface', () => {
    const { keys, html } = keysOf({ m: 'Essai {0} puis {0}, sans traduction', v0: 'X' }, 'ar')
    expect(keys.length).toBe(5)
    expect(new Set(keys).size).toBe(keys.length)
    expect(html).toContain('lang="fr"')
    expect(html.match(/X/g)).toHaveLength(2)
  })
})
