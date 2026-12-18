'use client'

import { createContext, useContext, type ReactNode } from 'react'

import type { DecisionStatus, ReadinessAfterSave } from './readiness-after-save'

/**
 * What the calculated-price editor lets the readiness section's decision
 * controls do (the approval follows the same rule). The editor owns the single refresh/stale
 * decision for the server-rendered section (readiness-after-save.ts), so a
 * recorded decision follows the same rule as a saved draft: refresh only when
 * no unsaved edit could be lost, otherwise mark the section out of date.
 */
export interface ReadinessActions {
  /**
   * True while the editor re-evaluates the page: no decision may start. While a
   * draft save is being reviewed or sent, its own modal dialog makes the section
   * inert, and the database refuses a decision on a replaced draft anyway.
   */
  readonly locked: boolean
  /** Reports a decision's answer; the editor refreshes, marks the section out of date, or leaves it, and says which. */
  readonly afterDecision: (status: DecisionStatus) => ReadinessAfterSave
}

const ReadinessActionsContext = createContext<ReadinessActions | null>(null)

export function ReadinessActionsProvider({ value, children }: { value: ReadinessActions; children: ReactNode }) {
  return <ReadinessActionsContext.Provider value={value}>{children}</ReadinessActionsContext.Provider>
}

/** Null outside the editor: the controls then ask the owner to reload instead of refreshing anything. */
export function useReadinessActions(): ReadinessActions | null {
  return useContext(ReadinessActionsContext)
}
