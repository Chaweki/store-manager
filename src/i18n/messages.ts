import type { Locale } from '@/domain/types'

// The catalogue's interface texts. French is the source text; the Arabic still needs a native review. The catalogue is
// served in French and Arabic, the languages of the products' own texts; the English entries give the titles of a page
// asked for at an English address.

export interface Messages {
  skipToContent: string
  mainNavigation: string
  catalogue: string
  catalogueIntro: string
  pieces: (count: number) => string
  emptyCatalogue: string
  backToCatalogue: string
  language: string
  reference: string
  collection: string
  noOnlinePurchase: string
  /** The same line in a live store, without the demonstration's « fictifs » sentence. */
  noOnlinePurchaseLive: string
  demoNotice: string
  translationNotice?: string
  collections: string
  collectionsIntro: string
  noCollections: string
  notFoundTitle: string
  notFoundText: string
  errorTitle: string
  errorText: string
  retry: string
}

export const messages: Record<Locale, Messages> = {
  fr: {
    skipToContent: 'Aller au contenu',
    mainNavigation: 'Navigation principale',
    catalogue: 'Catalogue',
    catalogueIntro: 'Les bijoux publiés par la boutique, à leur prix en vigueur.',
    pieces: (count) => `${count} ${count > 1 ? 'bijoux' : 'bijou'}`,
    emptyCatalogue: 'Aucun bijou publié pour le moment.',
    backToCatalogue: 'Retour au catalogue',
    language: 'Langue',
    reference: 'Référence',
    collection: 'Collection',
    noOnlinePurchase: "Pas d'achat en ligne. Prix et caractéristiques fictifs.",
    noOnlinePurchaseLive: "Pas d'achat en ligne.",
    demoNotice: 'Démonstration · bijoux, prix et images fictifs',
    collections: 'Collections',
    collectionsIntro: 'Les collections publiées, avec leurs bijoux en vitrine.',
    noCollections: 'Aucune collection à afficher pour le moment.',
    notFoundTitle: 'Page introuvable',
    notFoundText: 'Cette page n’existe pas, ou ce bijou n’est plus publié.',
    errorTitle: 'Catalogue indisponible',
    errorText: 'Cette page ne peut pas s’afficher pour le moment. Rien n’a été envoyé. Réessayez dans un instant.',
    retry: 'Réessayer',
  },
  en: {
    skipToContent: 'Skip to content',
    mainNavigation: 'Main navigation',
    catalogue: 'Catalogue',
    catalogueIntro: 'The pieces the store has published, at their current price.',
    pieces: (count) => `${count} ${count === 1 ? 'piece' : 'pieces'}`,
    emptyCatalogue: 'No published pieces yet.',
    backToCatalogue: 'Back to the catalogue',
    language: 'Language',
    reference: 'Reference',
    collection: 'Collection',
    noOnlinePurchase: 'No online purchase. Fictional prices and specifications.',
    noOnlinePurchaseLive: 'No online purchase.',
    demoNotice: 'Demonstration · fictional pieces, prices and images',
    translationNotice: 'Provisional English translation',
    collections: 'Collections',
    collectionsIntro: 'The published collections and their pieces on display.',
    noCollections: 'No collections to display yet.',
    notFoundTitle: 'Page not found',
    notFoundText: 'This page does not exist, or this piece is no longer published.',
    errorTitle: 'Catalogue unavailable',
    errorText: 'This page cannot be shown right now. Nothing was sent. Please try again in a moment.',
    retry: 'Try again',
  },
  ar: {
    skipToContent: 'انتقل إلى المحتوى',
    mainNavigation: 'التنقل الرئيسي',
    catalogue: 'الكتالوج',
    catalogueIntro: 'المجوهرات التي نشرها المحل بأسعارها الحالية.',
    pieces: (count) => `عدد القطع: ${count}`,
    emptyCatalogue: 'لا توجد قطع منشورة حالياً.',
    backToCatalogue: 'العودة إلى الكتالوج',
    language: 'اللغة',
    reference: 'المرجع',
    collection: 'المجموعة',
    noOnlinePurchase: 'لا شراء عبر الإنترنت. الأسعار والمواصفات افتراضية.',
    noOnlinePurchaseLive: 'لا شراء عبر الإنترنت.',
    demoNotice: 'عرض تجريبي · المجوهرات والأسعار والصور افتراضية',
    translationNotice: 'نص عربي بانتظار مراجعة لغوية',
    collections: 'المجموعات',
    collectionsIntro: 'المجموعات المنشورة وقطعها المعروضة.',
    noCollections: 'لا توجد مجموعات لعرضها حالياً.',
    notFoundTitle: 'الصفحة غير موجودة',
    notFoundText: 'هذه الصفحة غير موجودة، أو أن هذه القطعة لم تعد منشورة.',
    errorTitle: 'الكتالوج غير متاح',
    errorText: 'تعذّر عرض هذه الصفحة حالياً. لم يُرسَل أي شيء. أعد المحاولة بعد لحظات.',
    retry: 'إعادة المحاولة',
  },
}
