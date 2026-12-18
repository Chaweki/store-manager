import type { Category, Collection } from '@/domain/types'

// The fictional store's categories and its two collections (npm run setup creates the collections: scripts/seed.ts).

export const categories: Category[] = [
  { id: 'rings', name: { fr: 'Bagues', en: 'Rings', ar: 'الخواتم' } },
  { id: 'necklaces', name: { fr: 'Colliers', en: 'Necklaces', ar: 'القلائد' } },
  { id: 'bracelets', name: { fr: 'Bracelets', en: 'Bracelets', ar: 'الأساور' } },
  { id: 'earrings', name: { fr: "Boucles d'oreilles", en: 'Earrings', ar: 'الأقراط' } },
]

export const collections: Collection[] = [
  {
    id: 'signature',
    name: { fr: 'Collection Signature', en: 'Signature collection', ar: 'مجموعة التوقيع' },
    description: {
      fr: 'Les pièces qui portent le style de la maison.',
      en: 'The pieces that carry the house style.',
      ar: 'القطع التي تحمل أسلوب الدار.',
    },
  },
  {
    id: 'mariage',
    name: { fr: 'Mariage', en: 'Bridal', ar: 'الزفاف' },
    description: {
      fr: 'Bagues de fiançailles et alliances.',
      en: 'Engagement rings and wedding bands.',
      ar: 'خواتم الخطوبة ودبل الزواج.',
    },
  },
]
