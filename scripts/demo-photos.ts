// Synthetic product images for the demonstration data: flat vector drawings of fictional jewellery, rendered to JPEG
// with sharp. They are drawn here, from code, so the repository holds no photograph and no third-party image; anyone can
// regenerate them. They are illustrations, not photographs, and the catalogue says the store is fictional.
import sharp from 'sharp'

export type Metal = 'yellow' | 'white' | 'rose'
export type Gem = 'sapphire' | 'emerald' | 'ruby' | 'clear' | 'pearl' | 'none'
export type Shape = 'ring' | 'solitaire' | 'band' | 'pendant' | 'pearls' | 'bangle' | 'chain'
export type Drawing = { readonly shape: Shape; readonly metal: Metal; readonly gem: Gem; readonly backdrop: number }

const METALS: Record<Metal, readonly [string, string, string]> = {
  yellow: ['#F7E7B0', '#D2AA52', '#8A6620'],
  white: ['#F6F7F8', '#C3C8CD', '#7D848B'],
  rose: ['#F7D6C6', '#CC8E74', '#8C5440'],
}
const GEMS: Record<Exclude<Gem, 'none'>, readonly [string, string]> = {
  sapphire: ['#7FA6E8', '#1D3B8A'],
  emerald: ['#7FD9A8', '#0E6B47'],
  ruby: ['#F08A9A', '#8E1730'],
  clear: ['#FFFFFF', '#AEB8C4'],
  pearl: ['#FFFDF8', '#D9CFC2'],
}
const BACKDROPS: readonly (readonly [string, string])[] = [
  ['#F5F0E8', '#E3D9CB'],
  ['#EEF1F2', '#D3DADE'],
  ['#F4ECEA', '#E0CFCB'],
  ['#EFF0EA', '#D6D9CC'],
]

function defs(drawing: Drawing): string {
  const [light, mid, dark] = METALS[drawing.metal]
  const [back, edge] = BACKDROPS[drawing.backdrop % BACKDROPS.length]
  const gem = drawing.gem === 'none' ? GEMS.clear : GEMS[drawing.gem]
  return `<defs>
  <radialGradient id="back" cx="50%" cy="42%" r="70%"><stop offset="0" stop-color="${back}"/><stop offset="1" stop-color="${edge}"/></radialGradient>
  <linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="0.45" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
  <linearGradient id="metal-back" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
  <radialGradient id="gem" cx="38%" cy="32%" r="75%"><stop offset="0" stop-color="${gem[0]}"/><stop offset="1" stop-color="${gem[1]}"/></radialGradient>
  <radialGradient id="shadow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#000" stop-opacity="0.18"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
</defs>
<rect width="1200" height="1200" fill="url(#back)"/>`
}

/** A cut stone seen from above: an outline and its facets. */
function stone(cx: number, cy: number, r: number): string {
  const points = Array.from({ length: 8 }, (_, i) => {
    const angle = (Math.PI / 4) * i + Math.PI / 8
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`
  })
  const inner = r * 0.52
  const table = Array.from({ length: 8 }, (_, i) => {
    const angle = (Math.PI / 4) * i + Math.PI / 8
    return `${(cx + inner * Math.cos(angle)).toFixed(1)},${(cy + inner * Math.sin(angle)).toFixed(1)}`
  })
  const facets = points.map((point, i) => `<line x1="${point.split(',')[0]}" y1="${point.split(',')[1]}" x2="${table[i].split(',')[0]}" y2="${table[i].split(',')[1]}"/>`).join('')
  return `<polygon points="${points.join(' ')}" fill="url(#gem)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="3"/>
  <polygon points="${table.join(' ')}" fill="#ffffff" fill-opacity="0.16" stroke="#ffffff" stroke-opacity="0.6" stroke-width="2"/>
  <g stroke="#ffffff" stroke-opacity="0.45" stroke-width="2">${facets}</g>
  <ellipse cx="${cx - r * 0.3}" cy="${cy - r * 0.35}" rx="${r * 0.18}" ry="${r * 0.1}" fill="#ffffff" fill-opacity="0.7" transform="rotate(-30 ${cx - r * 0.3} ${cy - r * 0.35})"/>`
}

function pearl(cx: number, cy: number, r: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#gem)" stroke="#000" stroke-opacity="0.06" stroke-width="2"/>
  <circle cx="${cx - r * 0.35}" cy="${cy - r * 0.35}" r="${r * 0.22}" fill="#ffffff" fill-opacity="0.85"/>`
}

const shadow = (cx: number, cy: number, rx: number, ry: number) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="url(#shadow)"/>`

function piece(drawing: Drawing): string {
  switch (drawing.shape) {
    case 'ring':
    case 'solitaire':
    case 'band': {
      const thick = drawing.shape === 'band' ? 70 : 44
      const head = drawing.shape === 'band' ? '' : drawing.shape === 'solitaire'
        ? `<path d="M548 572 L578 498 M652 572 L622 498 M600 572 L600 500" fill="none" stroke="url(#metal)" stroke-width="14" stroke-linecap="round"/>${stone(600, 452, 92)}`
        : `<path d="M520 578 Q600 470 680 578 Z" fill="url(#metal)"/>${stone(600, 488, 70)}`
      return `${shadow(600, 900, 330, 50)}
  <ellipse cx="600" cy="690" rx="270" ry="118" fill="none" stroke="url(#metal-back)" stroke-width="${thick}"/>
  <path d="M330 690 A270 118 0 0 0 870 690" fill="none" stroke="url(#metal)" stroke-width="${thick}" stroke-linecap="round"/>
  <path d="M360 700 A250 100 0 0 0 840 700" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="6"/>
  ${head}`
    }
    case 'pendant':
      return `${shadow(600, 1010, 200, 34)}
  <path d="M230 160 C 260 785, 940 785, 970 160" fill="none" stroke="url(#metal)" stroke-width="10" stroke-dasharray="2 16" stroke-linecap="round"/>
  <circle cx="600" cy="642" r="16" fill="none" stroke="url(#metal)" stroke-width="10"/>
  <path d="M600 658 C 690 718, 700 838, 600 918 C 500 838, 510 718, 600 658 Z" fill="url(#metal)"/>
  ${stone(600, 790, 74)}`
    case 'pearls': {
      const beads = Array.from({ length: 23 }, (_, i) => {
        const t = i / 22
        const x = 220 + 760 * t
        const y = 180 + 560 * Math.sin(Math.PI * t)
        return pearl(Number(x.toFixed(1)), Number(y.toFixed(1)), 26 + 10 * Math.sin(Math.PI * t))
      }).join('')
      return `${shadow(600, 960, 330, 40)}${beads}`
    }
    case 'bangle': {
      const studs = drawing.gem === 'none' ? '' : [-0.55, 0, 0.55].map((k) => stone(600 + 300 * k, 760 + 70 * (1 - Math.abs(k) * 1.5), 34)).join('')
      return `${shadow(600, 930, 380, 50)}
  <ellipse cx="600" cy="640" rx="340" ry="190" fill="none" stroke="url(#metal-back)" stroke-width="60"/>
  <path d="M260 640 A340 190 0 0 0 940 640" fill="none" stroke="url(#metal)" stroke-width="64" stroke-linecap="round"/>
  <path d="M300 660 A310 165 0 0 0 900 660" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="7"/>
  ${studs}`
    }
    case 'chain': {
      const links = Array.from({ length: 14 }, (_, i) => {
        const t = i / 13
        const x = 200 + 800 * t
        const y = 560 + 150 * Math.sin(Math.PI * t)
        return `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="34" ry="20" fill="none" stroke="url(#metal)" stroke-width="12" transform="rotate(${(i % 2 ? 18 : -18)} ${x.toFixed(1)} ${y.toFixed(1)})"/>`
      }).join('')
      const gems = drawing.gem === 'none' ? '' : [0.25, 0.5, 0.75].map((t) => stone(200 + 800 * t, 560 + 150 * Math.sin(Math.PI * t) + 52, 30)).join('')
      return `${shadow(600, 880, 400, 40)}${links}${gems}`
    }
  }
}

/** The drawing as SVG text (1200 × 1200). */
export function demoSvg(drawing: Drawing): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200">${defs(drawing)}${piece(drawing)}</svg>`
}

/** The drawing as a JPEG file's bytes. */
export function demoJpeg(drawing: Drawing): Promise<Buffer> {
  return sharp(Buffer.from(demoSvg(drawing))).jpeg({ quality: 88, mozjpeg: true }).toBuffer()
}
