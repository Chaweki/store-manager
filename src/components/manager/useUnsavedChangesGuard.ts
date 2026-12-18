'use client'

import { useCallback, useEffect, useState } from 'react'

export type PendingLeave = { kind: 'link'; href: string } | { kind: 'sign-out'; run: () => void }

let holdSignOut: ((run: () => void) => void) | null = null

/** The shell's sign-out controls go through here, so an active guard asks before the session ends. */
export function requestSignOut(run: () => void) {
  if (holdSignOut) holdSignOut(run)
  else run()
}

/**
 * Leaving a page with unsaved changes asks for confirmation. It catches link clicks and sign-outs, which the caller
 * confirms with a dialog, and page unloads, which the browser confirms. The browser's Back button in a client
 * navigation cannot be held back this way.
 */
export function useUnsavedChangesGuard(active: boolean) {
  const [pending, setPending] = useState<PendingLeave | null>(null)
  const stay = useCallback(() => setPending(null), [])

  useEffect(() => {
    if (!active) return
    function onBeforeUnload(event: BeforeUnloadEvent) { event.preventDefault() }
    function onClick(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return
      const url = new URL(link.href, window.location.href)
      if (url.origin !== window.location.origin) return
      // A link within the page, such as the skip link, leaves nothing behind.
      if (url.pathname === window.location.pathname && url.search === window.location.search) return
      // On window, in the capture phase: before React and the router see the click.
      event.preventDefault()
      event.stopPropagation()
      setPending({ kind: 'link', href: `${url.pathname}${url.search}${url.hash}` })
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('click', onClick, true)
    holdSignOut = (run) => setPending({ kind: 'sign-out', run })
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('click', onClick, true)
      holdSignOut = null
    }
  }, [active])

  return { pending, stay }
}
