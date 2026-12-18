import localFont from 'next/font/local'

// SIL Open Font License originals from google/fonts, with licenses in font-assets.
// Keep the default French light pairing preloaded; other faces load on demand.
const unbounded = localFont({ src: './font-assets/Unbounded[wght].ttf', weight: '300 500', variable: '--font-unbounded', display: 'swap' })
const onest = localFont({ src: './font-assets/Onest[wght].ttf', weight: '400 600', variable: '--font-onest', display: 'swap' })
const italiana = localFont({ src: './font-assets/Italiana-Regular.ttf', weight: '400', variable: '--font-italiana', display: 'swap', preload: false })
const alexandria = localFont({ src: './font-assets/Alexandria[wght].ttf', weight: '300 400', variable: '--font-alexandria', display: 'swap', preload: false })
const readex = localFont({ src: './font-assets/ReadexPro[HEXP,wght].ttf', weight: '400 600', variable: '--font-readex', display: 'swap', preload: false })
const amiri = localFont({
  src: [
    { path: './font-assets/Amiri-Regular.ttf', weight: '400' },
    { path: './font-assets/Amiri-Bold.ttf', weight: '700' },
  ],
  variable: '--font-amiri',
  display: 'swap',
  preload: false,
})

export const fontVariables = [unbounded, onest, italiana, alexandria, readex, amiri].map((font) => font.variable).join(' ')
