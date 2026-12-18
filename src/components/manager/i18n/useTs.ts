'use client'

import { useCallback } from 'react'

import { useManagerLanguage } from '../useManagerLanguage'
import { translateText } from './translate'

/** A client component's translator for plain strings (aria-label, placeholder, title). */
export function useTs(): (message: string, values?: readonly string[]) => string {
  const language = useManagerLanguage()
  return useCallback((message: string, values?: readonly string[]) => translateText(language, message, values), [language])
}
