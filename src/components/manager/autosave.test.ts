import { describe, expect, it } from 'vitest'

import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_LIMIT, autosaveDue, resendDue, type AutosaveConditions } from './autosave'

const due: AutosaveConditions = { ready: true, productExists: true, dirty: true, valid: true, busy: false, online: true, conflict: false, unconfirmed: false, uploading: false, discarded: false }

describe('autosave rules', () => {
  it('saves an existing product\'s valid changes after 1.5 s of quiet', () => {
    expect(AUTOSAVE_DELAY_MS).toBe(1500)
    expect(autosaveDue(due)).toBe(true)
  })

  it('waits in every other case: nothing to save, a new product (D1a), invalid fields, one save at a time, offline, conflict, an unconfirmed save, an upload, a left form', () => {
    for (const change of [{ ready: false }, { productExists: false }, { dirty: false }, { valid: false }, { busy: true }, { online: false }, { conflict: true }, { unconfirmed: true }, { uploading: true }, { discarded: true }]) {
      expect(autosaveDue({ ...due, ...change }), JSON.stringify(change)).toBe(false)
    }
  })

  it('resends an unconfirmed save a few times, only online, one at a time, never after a conflict', () => {
    const resend = { unconfirmed: true, attempts: 0, busy: false, online: true, conflict: false, discarded: false }
    expect(resendDue(resend)).toBe(true)
    expect(resendDue({ ...resend, attempts: AUTOSAVE_RETRY_LIMIT - 1 })).toBe(true)
    for (const change of [{ unconfirmed: false }, { attempts: AUTOSAVE_RETRY_LIMIT }, { busy: true }, { online: false }, { conflict: true }, { discarded: true }]) {
      expect(resendDue({ ...resend, ...change }), JSON.stringify(change)).toBe(false)
    }
  })
})
