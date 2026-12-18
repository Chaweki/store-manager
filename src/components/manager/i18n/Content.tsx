import { T } from './T'

// Interface texts that stand in for missing content: « Bijou sans nom » (lib/manager-dashboard.ts,
// lib/manager-collections.ts, product-detail-view.ts, ProductList.tsx) and a product's missing collection (« Sans
// collection », « Collection indisponible »). Phrases no owner would give as a name; a numbered stand-in (« Produit 12 »)
// could be a real name, so its callers render it with <T> themselves.
const STAND_IN = /^(?:Bijou sans nom|Sans collection|Collection indisponible)$/

/**
 * Store content (a product or collection name, a description, a file name, a person's
 * label) shown as entered, never translated, so a name that happens to read like an interface text stays a name. It is
 * isolated in its own direction and marked with its language: Arabic script `lang="ar"`, Latin script `lang="fr"`. Only
 * an interface text standing in for missing content is translated.
 */
export function Content({ children }: { children: string }) {
  if (STAND_IN.test(children)) return <T>{children}</T>
  const lang = /\p{Script=Arabic}/u.test(children) ? 'ar' : /\p{Script=Latin}/u.test(children) ? 'fr' : undefined
  return <bdi lang={lang}>{children}</bdi>
}
