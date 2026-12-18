'use client'

import type { ReactNode } from 'react'

import { useManagerLanguage } from '../useManagerLanguage'

/**
 * A value that reads left to right, isolated from the text around it, in either interface direction: prices and
 * amounts, weights, figures, dates and times, identifiers, e-mail addresses, URLs and code. Without it, "1 234,56 $US"
 * alone in a right-to-left line would show as "US$ 1 234,56".
 */
export function Ltr({ children, className }: { children: ReactNode; className?: string }) {
  // Text with Latin letters (a French date, a reference) is marked French in a French or Arabic page, where values are
  // written the French way; in the English page values are written in English and take the page's language. A code
  // (« EUR ») is never marked.
  const language = useManagerLanguage()
  const text = typeof children === 'string' ? children : Array.isArray(children) && children.every((child) => typeof child === 'string') ? children.join('') : null
  const french = language !== 'en' && text !== null && /\p{Script=Latin}/u.test(text) && !/^[A-Z0-9_.-]+$/.test(text)
  return <bdi dir="ltr" lang={french ? 'fr' : undefined} className={className}>{children}</bdi>
}
