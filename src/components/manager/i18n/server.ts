import { cookies } from 'next/headers'

import { LANGUAGE_COOKIE, languageOf, type ManagerLanguage } from '../language'
import { translateText } from './translate'

/** The interface language of this request, from the per-browser cookie. */
export async function requestLanguage(): Promise<ManagerLanguage> {
  return languageOf((await cookies()).get(LANGUAGE_COOKIE)?.value)
}

/**
 * A server component's translator for plain strings (aria-label, page titles). A language switch refreshes
 * the server components (router.refresh), so these follow the switch too.
 */
export async function getTs(): Promise<(message: string, values?: readonly string[]) => string> {
  const language = await requestLanguage()
  return (message, values) => translateText(language, message, values)
}
