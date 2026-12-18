'use client'

import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'

import { Dialog } from './v2/Dialog'
import { Icon } from './v2/Icon'
import { useTs } from './i18n/useTs'

/**
 * Tablet navigation (768–1023 px): the top bar's menu button opens the
 * sidebar tree in a modal side drawer. The V2 Dialog traps
 * focus, closes on Escape and returns focus to the menu button; a link, the
 * close button, the scrim, a route change or a desktop width also close it.
 */
export function ManagerDrawer({ children }: { children: ReactNode }) {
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
    const desktop = window.matchMedia('(min-width: 1024px)')
    function onWidthChange() { if (desktop.matches) setOpen(false) }
    // The drawer's content fills the dialog box, so a click whose target is the dialog itself landed on ::backdrop.
    function onScrimClick(event: globalThis.MouseEvent) {
      if (event.target instanceof HTMLDialogElement && event.target.classList.contains('v2-drawer')) setOpen(false)
    }
    desktop.addEventListener('change', onWidthChange)
    document.addEventListener('click', onScrimClick)
    return () => {
      desktop.removeEventListener('change', onWidthChange)
      document.removeEventListener('click', onScrimClick)
    }
  }, [open])

  function closeOnLink(event: MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest('a[href]')) setOpen(false)
  }

  return <>
    <button type="button" className="v2-topbar__icon-button v2-topbar__menu" aria-label={ts("Ouvrir la navigation")} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Icon name="list" size={22} />
    </button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Navigation" className="v2-drawer">
      <div className="v2-drawer__body" onClick={closeOnLink}>
        <button type="button" className="v2-topbar__icon-button v2-drawer__close" aria-label={ts("Fermer la navigation")} onClick={() => setOpen(false)}>
          <Icon name="x" size={20} />
        </button>
        {children}
      </div>
    </Dialog>
  </>
}
