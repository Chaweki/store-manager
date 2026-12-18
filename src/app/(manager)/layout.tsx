import type { ReactNode } from 'react'
import { cookies } from 'next/headers'

import { directionOf, LANGUAGE_COOKIE, languageOf } from '@/components/manager/language'
import { THEME_COOKIE, themeOf } from '@/components/manager/theme'
import { ManagerLanguageProvider } from '@/components/manager/useManagerLanguage'
import { ManagerThemeProvider } from '@/components/manager/useManagerTheme'
import { managerFontVariables } from '@/lib/manager-fonts'

import '../globals.css'
import './manager.css'
import './manager-v2.css'
import './manager-v2-shell.css'
import './manager-v2-login.css'
import './manager-v2-list.css'
import './manager-v2-editor.css'
import './manager-v2-detail.css'
import './manager-v2-collections.css'
import './manager-v2-library.css'
import './manager-v2-gold.css'
import './manager-v2-dashboard.css'
import './manager-v2-affected.css'
import './manager-v2-reference.css'
import './manager-v2-prices.css'

export const metadata = { title: 'Maison Ondaine · Gestion', robots: { index: false, follow: false } }

export default async function ManagerRoot({ children }: { children: ReactNode }) {
  const store = await cookies()
  // The theme chosen in this browser (Système by default), rendered from the first paint.
  const theme = themeOf(store.get(THEME_COOKIE)?.value)
  // The language chosen in this browser (English by default) gives the document's language and direction from the
  // first paint; a text without a translation is marked French where it shows.
  const language = languageOf(store.get(LANGUAGE_COOKIE)?.value)
  return <html lang={language} dir={directionOf(language)} className={managerFontVariables} data-manager-theme={theme} data-manager-language={language}>
    <body className="manager-body"><ManagerThemeProvider theme={theme}><ManagerLanguageProvider language={language}>{children}</ManagerLanguageProvider></ManagerThemeProvider></body>
  </html>
}

import './manager-v2-settings.css'
