import type { IconName } from './v2/Icon'

// The Manager's navigation tree, shared by the sidebar, the tablet drawer, the
// mobile bottom bar and its « Plus » sheet. « Prix et or » groups the price,
// gold-rate, exchange-rate and rounding pages.

export type Destination = { label: string; icon: IconName; href: string }
/** id: a stable ASCII key for the group's label id (the label has spaces and accents). */
export type DestinationGroup = { id: string; label: string; items: Destination[] }
/** content: a store name (a product, a collection), shown as entered and never translated. */
export type Breadcrumb = { label: string; href?: string; content?: boolean }

export const productsDestination: Destination = { label: 'Produits', icon: 'diamond', href: '/manager' }

export const collectionsDestination: Destination = { label: 'Collections', icon: 'folders', href: '/manager/collections' }
export const photosDestination: Destination = { label: 'Photothèque', icon: 'image-square', href: '/manager/photos' }
export const currencyDestination: Destination = { label: 'Prix', icon: 'calculator', href: '/manager/pricing' }
export const goldDestination: Destination = { label: 'Cours de l’or', icon: 'coins', href: '/manager/gold-rates' }
export const exchangeRatesDestination: Destination = { label: 'Taux de change', icon: 'arrows-left-right', href: '/manager/exchange-rates' }
export const priceRoundingDestination: Destination = { label: 'Arrondi des prix', icon: 'ruler', href: '/manager/price-rounding' }

export const settingsDestination: Destination = { label: 'Paramètres', icon: 'gear', href: '/manager/settings' }

/** The section a page belongs to, which marks its navigation entry as current. */
export type ManagerSection = 'products' | 'collections' | 'photos' | 'currency' | 'gold' | 'exchange-rates' | 'price-rounding' | 'settings' | 'dashboard'
export const dashboardDestination: Destination = { label: 'Tableau de bord', icon: 'squares-four', href: '/manager/dashboard' }
export const sectionDestinations: Record<ManagerSection, Destination> = { dashboard: dashboardDestination, products: productsDestination, collections: collectionsDestination, photos: photosDestination, currency: currencyDestination, gold: goldDestination, 'exchange-rates': exchangeRatesDestination, 'price-rounding': priceRoundingDestination, settings: settingsDestination }


export const destinationGroups: DestinationGroup[] = [
  { id: 'catalogue', label: 'Catalogue', items: [productsDestination, collectionsDestination, photosDestination] },
  { id: 'pricing', label: 'Prix et or', items: [currencyDestination, goldDestination, exchangeRatesDestination, priceRoundingDestination] },
  { id: 'boutique', label: 'Boutique', items: [settingsDestination] },
]

/** The published catalogue, in a new tab. */
export const storefrontDestination: Destination = { label: 'Voir la vitrine', icon: 'arrow-square-out', href: '/fr' }

/** Mobile bottom bar (< 768 px) before its Plus button, with short labels for "Tableau de bord" and "Photothèque". */
export const bottomBarDestinations: Destination[] = [
  { ...dashboardDestination, label: 'Accueil' },
  productsDestination,
  collectionsDestination,
  { ...photosDestination, label: 'Photos' },
]

/** The Plus sheet lists, under their labels, the groups the bottom bar has no room for. */
export const plusSheetGroups: DestinationGroup[] = destinationGroups.filter((group) => group.id !== 'catalogue')
export const plusSheetDestinations: Destination[] = plusSheetGroups.flatMap((group) => group.items)

/** The account menu's note; 8 h is the session lifetime of src/server/auth/policy.ts (`SESSION_LIFETIME_SECONDS`). */
export const sessionNote = { title: 'Compte propriétaire', detail: 'Session de 8 h' }
