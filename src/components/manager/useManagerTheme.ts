'use client'

import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react'

import { DEFAULT_THEME, themeCookie, themeOf, type ManagerTheme } from './theme'

// The current theme on the client, shared by the top-bar menu, the « Plus » sheet and the settings panel.
// A choice applies at once: it sets the document's attribute and the cookie, with no navigation, reload or new render
// of the page, so the URL, the entries, an open dialog and any pending save are untouched.

const CHANGE = 'djs-manager-theme-change'

/** The theme the layout read from the cookie: what the server renders and hydration starts from. */
const RenderedTheme = createContext<ManagerTheme>(DEFAULT_THEME)

export function ManagerThemeProvider({ theme, children }: { theme: ManagerTheme; children?: ReactNode }) {
  return createElement(RenderedTheme.Provider, { value: theme }, children)
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(CHANGE, listener)
  return () => window.removeEventListener(CHANGE, listener)
}

const snapshot = (): ManagerTheme => themeOf(document.documentElement.dataset.managerTheme)

/** The theme the document shows. */
export function useManagerTheme(): ManagerTheme {
  const rendered = useContext(RenderedTheme)
  return useSyncExternalStore(subscribe, snapshot, () => rendered)
}

export function applyTheme(theme: ManagerTheme): void {
  document.documentElement.dataset.managerTheme = theme
  document.cookie = themeCookie(theme, window.location.protocol === 'https:')
  window.dispatchEvent(new Event(CHANGE))
}
