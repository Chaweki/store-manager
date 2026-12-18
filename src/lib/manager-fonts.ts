import localFont from 'next/font/local'

import { fontVariables } from './fonts'

// The display face of the Manager's v2 styles (manager-v2.css): SIL Open Font
// License original from google/fonts, with its licence in font-assets. Declared
// apart from fonts.ts so storefront stylesheets do not carry it; only the
// Manager layout imports this module. Not preloaded: a screen that does not use
// it never downloads it.
const newsreader = localFont({ src: './font-assets/Newsreader[opsz,wght].ttf', weight: '200 800', variable: '--font-newsreader', display: 'swap', preload: false, adjustFontFallback: 'Times New Roman' })

export const managerFontVariables = `${fontVariables} ${newsreader.variable}`
