import type { StoreBranding } from '@/domain/types'

// Fictional boutique used across the design concept. Colours come from the
// design document's variables (vc-* light, vcd-* dark) of its Dark Luxury system.
export const store: StoreBranding = {
  id: 'maison-ondaine',
  name: 'Maison Ondaine',
  // The defaults of the saved settings (migration 20261120_120000_m8_store_settings); the live catalogue replaces the
  // name and the contact values with the saved ones. This frame stays for the fixture source and the closed catalogue.
  nameAr: null,
  isFictional: true,
  defaultLocale: 'fr',
  currency: 'EUR',
  tokens: {
    light: {
      ink: '#17161A',
      muted: '#4F4A47',
      accent: '#17161A',
      accentInk: '#F3EFE8',
      promo: '#5A1726',
      promoInk: '#F7E6E3',
      subtle: '#17161A14',
      card: '#FFFFFF59',
      lensRim: '#FFFFFFB3',
      levitation: '#3A2E2626',
    },
    dark: {
      ink: '#F1E9DC',
      muted: '#ABA295',
      accent: '#D6B77C',
      accentInk: '#15110D',
      promo: '#D6B77C',
      promoInk: '#15110D',
      subtle: '#F1E9DC14',
      card: '#F1E9DC0F',
      lensRim: '#D6B77C80',
      levitation: '#D6B77C38',
    },
  },
  typography: {
    latin: {
      light: { display: 'unbounded', text: 'onest' },
      dark: { display: 'italiana', text: 'onest' },
    },
    arabic: {
      light: { display: 'alexandria', text: 'readex' },
      dark: { display: 'amiri', text: 'readex' },
    },
  },
  contact: {
    whatsapp: {
      configured: false,
      value: null,
      label: {
        fr: 'Numéro WhatsApp non configuré (démonstration)',
        en: 'WhatsApp number not configured (demo)',
        ar: 'رقم واتساب غير مُعدّ (عرض تجريبي)',
      },
    },
    enquiry: {
      configured: false,
      value: null,
      label: {
        fr: 'Adresse de contact non configurée (démonstration)',
        en: 'Contact address not configured (demo)',
        ar: 'عنوان التواصل غير مُعدّ (عرض تجريبي)',
      },
    },
    appointment: {
      configured: false,
      value: null,
      label: {
        fr: 'Agenda de rendez-vous non configuré (démonstration)',
        en: 'Appointment calendar not configured (demo)',
        ar: 'جدول المواعيد غير مُعدّ (عرض تجريبي)',
      },
    },
  },
  translationStatus: { fr: 'source', ar: 'unreviewed', en: 'provisional' },
  timeZone: 'Europe/Paris',
}
