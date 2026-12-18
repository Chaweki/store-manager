'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'

import { LogoutButton } from './LogoutButton'
import { NavEntry, type CurrentState } from './ManagerNavEntry'
import { bottomBarDestinations, plusSheetGroups, sectionDestinations, storefrontDestination, type ManagerSection } from './shell-navigation'
import { LanguageSwitch } from './LanguageControls'
import { ThemeMenu } from './ThemeControls'
import { Dialog } from './v2/Dialog'
import { Icon } from './v2/Icon'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

/**
 * Mobile navigation (< 768 px): the bottom bar and its Plus sheet
 * (with the sidebar's groups). The sheet is a V2 Dialog, like the tablet drawer: a modal
 * that makes the rest of the page inert, the bar included, traps focus,
 * closes on Escape and returns focus to "Plus". Its backdrop leaves the bar
 * visible with "Plus" marked, as designed; a tap on the scrim or the bar, the
 * close button, a link, a route change or a wider window close it.
 */
/** `storefrontHref`: the « View storefront » address, resolved on the server (src/cms/catalogue-origin.ts). */
export function ManagerBottomBar({ current, section = 'products', storefrontHref = storefrontDestination.href }: { current: CurrentState; section?: ManagerSection; storefrontHref?: string }) {
  const ts = useTs()
  const [open, setOpen] = useState(false)
  const pathname = usePathname()
  const [lastPathname, setLastPathname] = useState(pathname)

  if (pathname !== lastPathname) {
    setLastPathname(pathname)
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const wide = window.matchMedia('(min-width: 768px)')
    function onWidthChange() { if (wide.matches) setOpen(false) }
    // The sheet's content fills the dialog box, so a click whose target is the dialog itself landed on ::backdrop.
    function onClick(event: MouseEvent) {
      if (!(event.target instanceof Element)) return
      if (event.target.matches('dialog.v2-sheet') || event.target.closest('dialog.v2-sheet a[href]')) setOpen(false)
    }
    wide.addEventListener('change', onWidthChange)
    document.addEventListener('click', onClick)
    return () => {
      wide.removeEventListener('change', onWidthChange)
      document.removeEventListener('click', onClick)
    }
  }, [open])

  return <>
    <Dialog open={open} onClose={() => setOpen(false)} title="Plus" className="v2-sheet">
      <button type="button" className="v2-topbar__icon-button" aria-label={ts("Fermer")} onClick={() => setOpen(false)}><Icon name="x" size={20} /></button>
      {/* The language and the appearance of this browser, before the destinations. */}
      <div className="v2-sheet__prefs">
        <p className="v2-sheet__prefs-title"><T>Langue et apparence · pour ce navigateur</T></p>
        <div className="v2-sheet__prefs-controls"><LanguageSwitch name="manager-language-sheet" /><ThemeMenu /></div>
      </div>
      {/* The groups keep their labels in the sheet, as in the sidebar. */}
      {plusSheetGroups.map((group) => <div key={group.id} className="v2-nav-group">
        <p className="v2-nav-group__label" id={`sheet-${group.id}`}><T>{group.label}</T></p>
        <ul className="v2-nav-list" aria-labelledby={`sheet-${group.id}`}>
          {group.items.map((item) => <li key={item.label}><NavEntry destination={item} /></li>)}
        </ul>
      </div>)}
      <ul className="v2-nav-list">
        <li><NavEntry destination={{ ...storefrontDestination, href: storefrontHref }} /></li>
        <li><LogoutButton /></li>
      </ul>
    </Dialog>
    <nav className="v2-bottom-nav" aria-label={ts("Gestion mobile")}>
      <ul className="v2-bottom-nav__list">
        {bottomBarDestinations.map((item) => <li key={item.label}><NavEntry destination={item} variant="tab" current={item.href && item.href === sectionDestinations[section].href ? current : undefined} /></li>)}
        <li>
          <button type="button" className="v2-tab v2-tab--plus" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
            <Icon name="dots-three-outline" size={22} />
            <span className="v2-tab__label"><T>Plus</T></span>
          </button>
        </li>
      </ul>
    </nav>
  </>
}
