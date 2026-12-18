import type { Scene } from '@/domain/types'

// One scene per display window: its titles and its palette (the Manager's settings show the light swatches). The pieces
// each window lists come from the database (src/cms/catalog.ts); here the lists are empty.
export const scenes: Scene[] = [
  {
    id: 'new-arrivals',
    kind: 'new-arrivals',
    title: { fr: 'Nouveautés', en: 'New arrivals', ar: 'الجديد' },
    lightName: { fr: 'Aube', en: 'Dawn', ar: 'الفجر' },
    description: {
      fr: 'Les pièces de la saison, sous la lumière de l’aube.',
      en: 'This season’s pieces, in the light of dawn.',
      ar: 'قطع الموسم في ضوء الفجر.',
    },
    palette: {
      light: { field: '#EADFD3', swatch: '#EADFD3', lensBase: '#EADFD3', tint: '#E8C9A6' },
      dark: { field: '#17120E', swatch: '#2A2018', lensBase: '#BBA993', tint: '#E8C9A6' },
    },
    productIds: [],
  },
  {
    id: 'rings',
    kind: 'category',
    title: { fr: 'Bagues', en: 'Rings', ar: 'الخواتم' },
    lightName: { fr: 'Givre', en: 'Frost', ar: 'الصقيع' },
    description: {
      fr: 'Solitaires et pierres de couleur, sous une lumière de givre.',
      en: 'Solitaires and coloured stones, in a frosty light.',
      ar: 'خواتم سوليتير وأحجار ملوّنة في ضوء الصقيع.',
    },
    palette: {
      light: { field: '#D9E1E3', swatch: '#D9E1E3', lensBase: '#D9E1E3', tint: '#C9D8DC' },
      dark: { field: '#0E171B', swatch: '#172A31', lensBase: '#A6B2B5', tint: '#C9D8DC' },
    },
    productIds: [],
  },
  {
    id: 'necklaces',
    kind: 'category',
    title: { fr: 'Colliers', en: 'Necklaces', ar: 'القلائد' },
    lightName: { fr: 'Poudre', en: 'Powder', ar: 'الورد' },
    description: {
      fr: 'Le pendentif de la saison, sous la lumière poudrée du matin.',
      en: 'This season’s pendant, in the powdery morning light.',
      ar: 'قلادة الموسم في ضوء الصباح الوردي.',
    },
    palette: {
      light: { field: '#E8D3CB', swatch: '#E8D3CB', lensBase: '#E8D3CB', tint: '#E7C2B4' },
      dark: { field: '#1A1013', swatch: '#301A20', lensBase: '#BB9F96', tint: '#E7C2B4' },
    },
    productIds: [],
  },
  {
    id: 'bracelets',
    kind: 'category',
    title: { fr: 'Bracelets', en: 'Bracelets', ar: 'الأساور' },
    lightName: { fr: 'Sable', en: 'Sand', ar: 'الرمل' },
    description: {
      fr: 'L’or poli sous une lumière de sable chaud.',
      en: 'Polished gold in a warm, sandy light.',
      ar: 'ذهب مصقول في ضوء رملي دافئ.',
    },
    palette: {
      light: { field: '#E2D3B8', swatch: '#E2D3B8', lensBase: '#E2D3B8', tint: '#DDC59A' },
      dark: { field: '#18120A', swatch: '#3A2914', lensBase: '#B8A47C', tint: '#DDC59A' },
    },
    productIds: [],
  },
]
