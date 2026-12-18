'use client'

import { DEFAULT_THEME, MANAGER_THEMES, THEME_ICONS, THEME_LABELS, themeOf } from './theme'
import { applyTheme, useManagerTheme } from './useManagerTheme'
import { Menu } from './v2/Menu'
import { Segmented } from './v2/Segmented'

/**
 * The theme menu of the top bar from 768 px and of the « Plus » sheet: the V2 menu,
 * its icon showing the current choice, with Clair, Sombre and « Système · par défaut ».
 */
export function ThemeMenu({ align = 'end' }: { align?: 'start' | 'end' }) {
  const theme = useManagerTheme()
  return <Menu
    label={`Apparence : ${THEME_LABELS[theme]}`}
    triggerIcon={THEME_ICONS[theme]}
    align={align}
    items={MANAGER_THEMES.map((option) => ({ id: option, label: option === DEFAULT_THEME ? `${THEME_LABELS[option]} · par défaut` : THEME_LABELS[option], icon: THEME_ICONS[option], onSelect: () => applyTheme(option) }))}
  />
}

/** In « Compte et sécurité »: the V2 segmented control Clair, Sombre, Système. */
export function ThemeChoice({ name }: { name: string }) {
  const theme = useManagerTheme()
  return <Segmented label="Apparence" name={name} value={theme} options={MANAGER_THEMES.map((option) => ({ value: option, label: THEME_LABELS[option] }))} onChange={(value) => applyTheme(themeOf(value))} />
}
