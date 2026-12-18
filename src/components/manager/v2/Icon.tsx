// Phosphor icon glyphs (MIT License, Copyright (c) Phosphor Icons; the licence
// text is in phosphor-LICENSE.txt), regular weight. The path data was exported
// from the Manager's design file, which draws them from Phosphor; each glyph keeps
// its own viewBox (Phosphor's 256-unit box, or the 18 px icon box).
// It lives in JSON because Tailwind scans every .ts/.tsx file in src/ and would
// read relative move commands as margin classes in the storefront stylesheet.
import glyphs from './icon-glyphs.json'

export type IconName = keyof typeof glyphs

/**
 * The icons that point along the line, mirrored in Arabic: chevrons, arrows, back,
 * sign-out and external link. Vertical arrows, refresh and every other icon keep their drawing.
 */
// Undo and redo turn the other way in Arabic, as their arrows read with the text.
export const MIRRORED_ICONS: ReadonlySet<IconName> = new Set<IconName>(['arrow-left', 'arrow-square-out', 'caret-left', 'caret-right', 'sign-out', 'arrow-counter-clockwise', 'arrow-clockwise'])

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const [viewBox, d] = glyphs[name]
  const classes = ['v2-icon', MIRRORED_ICONS.has(name) && 'v2-mirror', className].filter(Boolean).join(' ')
  return <svg className={classes} width={size} height={size} viewBox={viewBox} fill="currentColor" aria-hidden="true" focusable="false"><path d={d} /></svg>
}
