'use client'

import { useEffect, useRef, useState } from 'react'

import { useCollectionFlash } from './collection-requests'
import { ToastRegion, type ToastMessage } from './v2/Toast'

const toastEvent = 'manager-product-list-toast'

/** A confirmation from a row, which may leave the list when the page refreshes. */
export function announceProductListToast(message: string) {
  window.dispatchEvent(new CustomEvent<string>(toastEvent, { detail: message }))
}

/** Confirms once on the list what the previous page's request confirmed, such as a deleted draft, and what a row confirmed. */
export function ProductListFlash() {
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const count = useRef(0)
  useCollectionFlash(setToasts)
  useEffect(() => {
    function onToast(event: Event) {
      count.current += 1
      const message = (event as CustomEvent<string>).detail
      setToasts((shown) => [...shown, { id: `row-${count.current}`, tone: 'success', message }])
    }
    window.addEventListener(toastEvent, onToast)
    return () => window.removeEventListener(toastEvent, onToast)
  }, [])
  return <ToastRegion toasts={toasts} onDismiss={(dismissed) => setToasts((shown) => shown.filter((toast) => toast.id !== dismissed))} />
}
