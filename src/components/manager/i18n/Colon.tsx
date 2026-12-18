'use client'

import { useManagerLanguage } from '../useManagerLanguage'

/** The colon between a label and its value: with a space before it in French (« Façon : … »), without in English and Arabic. */
export function Colon() {
  return <>{useManagerLanguage() === 'fr' ? ' : ' : ': '}</>
}
