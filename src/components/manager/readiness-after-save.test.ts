import { describe, expect, it } from 'vitest'

import type { CalculatedDraftSubmitOutcome } from './calculated-draft-outcome'
import { readinessAfterSave } from './readiness-after-save'

// The editor's single decision point for the readiness
// section after a save answer. Only a confirmed save may refresh the page.

const all: ReadonlyArray<CalculatedDraftSubmitOutcome['status']> = ['saved', 'conflict', 'quote_changed', 'unchanged', 'preview_mismatch', 'currency_unavailable', 'invalid', 'not_found', 'failed']

describe('readiness after a save answer', () => {
  it('refreshes only after a confirmed save that returned the current draft', () => {
    expect(readinessAfterSave('saved', true)).toBe('refresh')
    expect(all.filter((status) => readinessAfterSave(status, true) === 'refresh')).toEqual(['saved'])
    expect(all.filter((status) => readinessAfterSave(status, false) === 'refresh')).toEqual([])
  })

  it('marks the section out of date, without refreshing, after every answer that may mean the stored state moved', () => {
    for (const status of ['conflict', 'quote_changed', 'unchanged', 'preview_mismatch', 'currency_unavailable', 'not_found', 'failed'] as const) {
      expect(readinessAfterSave(status, true), status).toBe('stale')
      expect(readinessAfterSave(status, false), status).toBe('stale')
    }
    // A save whose history could not be read back is not trusted to refresh.
    expect(readinessAfterSave('saved', false)).toBe('stale')
  })

  it('leaves the section as it is when the server refused the request and saved nothing', () => {
    expect(readinessAfterSave('invalid', true)).toBe('unchanged')
  })
})
