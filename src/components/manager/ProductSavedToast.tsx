'use client'

import { useEffect, type Dispatch, type SetStateAction } from 'react'

import type { ToastMessage } from './v2/Toast'

const storageKey = 'manager-product-saved'
export const productSavedMessage = 'Brouillon enregistré. La vitrine ne change pas avant la publication.'

/** Called only after the server confirmed a save, just before leaving for the review page. */
export function rememberProductSaved(id: number) {
  try { sessionStorage.setItem(storageKey, String(id)) } catch { /* Storage may be blocked: the review page still shows the saved draft. */ }
}

function takeProductSaved(id: number): boolean {
  try {
    if (sessionStorage.getItem(storageKey) !== String(id)) return false
    sessionStorage.removeItem(storageKey)
    return true
  } catch { return false }
}

/** On the detail page: confirms a save once. A reload or a shared link shows nothing, so it never claims a save it did not witness. */
export function useProductSavedToast(id: number, setToasts: Dispatch<SetStateAction<ToastMessage[]>>) {
  useEffect(() => {
    // The live region must be in the page before its toast arrives, or screen readers stay silent.
    const timer = window.setTimeout(() => {
      if (takeProductSaved(id)) setToasts((shown) => [...shown, { id: 'saved', tone: 'success', message: productSavedMessage }])
    }, 100)
    return () => window.clearTimeout(timer)
  }, [id, setToasts])
}
