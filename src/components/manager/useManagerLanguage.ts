'use client'

import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react'

import { directionOf, isManagerLanguage, languageCookie, SOURCE_LANGUAGE, type ManagerLanguage } from './language'

// The current interface language on the client, shared by the top-bar switch, the « Plus » sheet and the settings
// panel. A switch keeps the page and all unsaved work: it changes the document's language, direction and cookie, with
// no navigation or reload, so the URL, every entry, the editor's step, an open dialog and any pending save are
// untouched. The texts (<T>) follow this store, and the switch also refreshes the server components
// (LanguageControls.tsx), which keeps the client state.

const CHANGE = 'djs-manager-language-change'

/**
 * The language the layout read from the cookie: what the server renders and hydration starts from. Without a provider
 * (outside the Manager layout), the source language.
 */
const RenderedLanguage = createContext<ManagerLanguage>(SOURCE_LANGUAGE)

export function ManagerLanguageProvider({ language, children }: { language: ManagerLanguage; children?: ReactNode }) {
  return createElement(RenderedLanguage.Provider, { value: language }, children)
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(CHANGE, listener)
  return () => window.removeEventListener(CHANGE, listener)
}

/** The language the layout set on <html>; the source language where none is set (outside the Manager layout). */
const snapshot = (): ManagerLanguage => {
  const value = document.documentElement.dataset.managerLanguage
  return isManagerLanguage(value) ? value : SOURCE_LANGUAGE
}

/** The language the document shows. */
export function useManagerLanguage(): ManagerLanguage {
  const rendered = useContext(RenderedLanguage)
  return useSyncExternalStore(subscribe, snapshot, () => rendered)
}

export function applyLanguage(language: ManagerLanguage): void {
  const root = document.documentElement
  root.dataset.managerLanguage = language
  root.dir = directionOf(language)
  // The document says which language it shows.
  root.lang = language
  document.cookie = languageCookie(language, window.location.protocol === 'https:')
  window.dispatchEvent(new Event(CHANGE))
}
