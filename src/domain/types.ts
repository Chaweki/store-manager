// Data model of the digital storefront. Everything a boutique would edit in a
// CMS lives in these shapes; the components only read them. Mock data only:
// no CMS, database, payment or messaging integration in this experiment.

export const LOCALES = ['fr', 'en', 'ar'] as const
export type Locale = (typeof LOCALES)[number]

/** Every customer-facing string exists in each locale. */
export type Localized = Record<Locale, string>

export type ThemeMode = 'light' | 'dark'

import type { CurrencyCode } from './currency'
export type { CurrencyCode } from './currency'

/** Amounts are stored in minor units (cents) to avoid floating-point prices. */
export interface Money {
  amountMinor: number
  currency: CurrencyCode
}

export type FontId = 'unbounded' | 'onest' | 'italiana' | 'alexandria' | 'readex' | 'amiri'

export interface TypeRoles {
  display: FontId
  text: FontId
}

export interface ThemeTokens {
  ink: string
  muted: string
  /** Primary actions and the active scene marker. */
  accent: string
  accentInk: string
  /** Promotion headline, sale price and discount medallions. */
  promo: string
  promoInk: string
  /** Secondary buttons and the language/theme pill. */
  subtle: string
  /** Information panels on the sheet (specifications). */
  card: string
  /** Lens rim and levitation shadow (light) or light reflection (dark). */
  lensRim: string
  levitation: string
}

/** A contact channel that is deliberately not wired: nothing is ever sent. */
export interface DemoContact {
  configured: false
  /** Shown while no value is saved: « … non configuré (démonstration) ». */
  label: Localized
  /**
   * The value the owner saved in « Paramètres » (E.164 number, e-mail address or https link), or null. The catalogue of
   * this application does not show contact values.
   */
  value: string | null
}

export interface StoreBranding {
  id: string
  /** The name French and English pages show (the saved French name). */
  name: string
  /** The name Arabic pages show, or null, when Arabic pages show `name`. */
  nameAr: string | null
  /**
   * True for the fictional store (the frame, the fixture, the closed catalogue, every demonstration catalogue). False only
   * for a live store's verified public catalogue (src/cms/catalog.ts in live mode), and then the pages show
   * no demonstration disclosure.
   */
  isFictional: boolean
  defaultLocale: Locale
  currency: CurrencyCode
  tokens: Record<ThemeMode, ThemeTokens>
  /** Latin locales (fr, en) and Arabic each have a pairing per mode. */
  typography: Record<'latin' | 'arabic', Record<ThemeMode, TypeRoles>>
  contact: {
    whatsapp: DemoContact
    enquiry: DemoContact
    appointment: DemoContact
  }
  translationStatus: Record<Locale, 'source' | 'unreviewed' | 'provisional'>
  /** IANA time zone of the boutique, shown in the Manager's settings. */
  timeZone: string
}

export type CategoryId = 'rings' | 'necklaces' | 'bracelets' | 'earrings'

export interface Category {
  id: CategoryId
  name: Localized
}

export interface Collection {
  id: string
  name: Localized
  description: Localized
}

/**
 * A published collection as the shop shows it: its database id (the homepage document's reference),
 * its key (`stable_id`: the address `/{fr|ar}/collections/{key}`, which a rename never changes), its French and Arabic
 * names, and its publicly shown pieces (product ids), newest first publication first. Only the database catalogue has any
 * (the fixture's collections stay internal); English has none (no content, no French fallback).
 */
export interface PublicCollection {
  ref: number
  id: string
  name: { fr: string; ar: string }
  productIds: string[]
}

export interface MediaAsset {
  id: string
  file: string
  width: number
  height: number
}

/** How a studio photo sits inside a round lens (percentages and a zoom factor). */
export interface ImageFrame {
  focusX: number
  focusY: number
  /** 1 = the photo covers the lens; above 1 it is enlarged. A lens cannot zoom out further. */
  zoom: number
}

export interface ProductImage {
  mediaId: string
  alt: Localized
  role: 'studio' | 'cutout'
  frame: ImageFrame
}

export interface ProductSpec {
  label: Localized
  value: Localized
}

export interface Product {
  id: string
  /** The stored reference (the product's stable_id). A live store refuses a demonstration prefix (src/cms/store-mode.ts). */
  reference: string
  name: Localized
  /** Short line under the name on the turntable. */
  summary: Localized
  material: Localized
  description: Localized
  categoryId: CategoryId
  collectionIds: string[]
  /** Absent price means "price on request". */
  price?: Money
  availability?: 'in-store' | 'on-request'
  specs: ProductSpec[]
  images: ProductImage[]
  /** Where the jeweller's loupe opens on the studio photo. */
  loupe: ImageFrame
}

export type SceneId = 'new-arrivals' | 'rings' | 'necklaces' | 'bracelets'

export interface ScenePalette {
  /** Background of the scene. */
  field: string
  /** Colour of this scene's block in the scene rail. */
  swatch: string
  /** Colour inside the lenses (multiplied with the studio photo). */
  lensBase: string
  /** Soft-light tint laid over the lenses. */
  tint: string
}

export interface Scene {
  id: SceneId
  kind: 'new-arrivals' | 'category'
  title: Localized
  /** The poetic name of the light of this scene (Aube, Givre…). */
  lightName: Localized
  description: Localized
  palette: Record<ThemeMode, ScenePalette>
  /** The pieces the window lists, in order. */
  productIds: string[]
}

export interface StoreCatalog {
  store: StoreBranding
  /**
   * The languages the header's links offer (the database catalogue hides English). Absent: every
   * locale (the fixture catalogue). A page in another locale still answers and still marks its own language.
   */
  languages?: readonly Locale[]
  media: MediaAsset[]
  categories: Category[]
  collections: Collection[]
  /** The published collections the shop shows, in the page language's name order; absent: none. */
  publicCollections?: PublicCollection[]
  products: Product[]
  scenes: Scene[]
}
