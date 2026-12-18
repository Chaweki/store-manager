// The native store-settings reads on scripted connections: the singleton, the stored form, the owner check before any
// statement, sanitized failures. The real database is outside these unit tests.
import { describe, expect, it } from 'vitest'

import type { OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import {
  readPublicStoreSettingsNative, readStoreSettingsForOwnerNative, STORE_SETTINGS_OWNER_OPERATION, STORE_SETTINGS_PUBLIC_OPERATION, STORE_SETTINGS_SQL, STORE_SETTINGS_VALUES,
  storeSettingsFromRows,
} from './settings'

const owner = Object.freeze({ kind: 'owner', userId: 7 }) as OwnerPrincipal
const ROW = { id: 1, name_fr: 'Maison Ondaine', name_ar: null, whatsapp: null, enquiry_email: null, appointment_url: null, revision: 1 }
const RECORD = { nameFr: 'Maison Ondaine', nameAr: null, whatsapp: null, enquiryEmail: null, appointmentUrl: null, revision: 1 }

function db(answer: unknown[] | Error) {
  const sent: { text: string; values?: unknown[] }[] = []
  const queryable = {
    async query(text: string, values?: unknown[]) {
      sent.push({ text, values })
      if (answer instanceof Error) throw answer
      return { rows: answer }
    },
  } as unknown as Queryable
  return { queryable, sent }
}

async function failure(promise: Promise<unknown>): Promise<NativeOperationError> {
  const error = await promise.then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(NativeOperationError)
  expect(JSON.stringify(error) + String((error as Error).message)).not.toMatch(/secret-4242|store_settings/)
  return error as NativeOperationError
}

describe('native store-settings reads', () => {
  it('reads the singleton with one constant statement, two rows at most', async () => {
    expect(STORE_SETTINGS_SQL).toBe('SELECT s.id, s.name_fr, s.name_ar, s.whatsapp, s.enquiry_email, s.appointment_url, s.revision\nFROM public.store_settings s\nORDER BY s.id\nLIMIT $1')
    expect(STORE_SETTINGS_VALUES).toEqual([2])
    for (const read of [(q: Queryable) => readPublicStoreSettingsNative(q), (q: Queryable) => readStoreSettingsForOwnerNative(q, owner)]) {
      const scripted = db([ROW])
      expect(await read(scripted.queryable)).toEqual(RECORD)
      expect(scripted.sent).toEqual([{ text: STORE_SETTINGS_SQL, values: [2] }])
    }
    const configured = { ...ROW, name_ar: 'دار أوندين', whatsapp: '+213555123456', enquiry_email: 'contact@example.com', appointment_url: 'https://example.com/rdv', revision: 9 }
    expect(storeSettingsFromRows([configured], 'x')).toEqual({ nameFr: 'Maison Ondaine', nameAr: 'دار أوندين', whatsapp: '+213555123456', enquiryEmail: 'contact@example.com', appointmentUrl: 'https://example.com/rdv', revision: 9 })
  })

  it('refuses a broken singleton or a value the table would not hold (unreadable): no default stands in', () => {
    for (const rows of [
      [], [ROW, { ...ROW, id: 2 }], [{ ...ROW, id: 2 }], [{ ...ROW, revision: 0 }], [{ ...ROW, revision: '1' }], [{ ...ROW, revision: 2 ** 31 }],
      [{ ...ROW, name_fr: '' }], [{ ...ROW, name_fr: null }], [{ ...ROW, name_ar: '' }], [{ ...ROW, whatsapp: '0555123456' }],
      [{ ...ROW, enquiry_email: 'x' }], [{ ...ROW, appointment_url: 'http://example.com/' }], [null], ['row'], [[ROW]],
    ]) {
      let error: unknown
      try { storeSettingsFromRows(rows, STORE_SETTINGS_PUBLIC_OPERATION) } catch (caught) { error = caught }
      expect(error, JSON.stringify(rows)).toMatchObject({ category: 'unreadable', operation: STORE_SETTINGS_PUBLIC_OPERATION })
    }
    expect(() => storeSettingsFromRows('rows', 'x')).toThrow(NativeOperationError)
  })

  it('checks the owner before any statement; a driver failure is unavailable, without its message', async () => {
    const scripted = db([ROW])
    for (const principal of [null, undefined, { kind: 'owner', userId: 7 }, { kind: 'visitor' }]) {
      expect(await failure(readStoreSettingsForOwnerNative(scripted.queryable, principal as OwnerPrincipal))).toMatchObject({ category: 'forbidden', operation: STORE_SETTINGS_OWNER_OPERATION })
    }
    expect(scripted.sent).toEqual([])
    const broken = db(Object.assign(new Error('relation "store_settings" secret-4242'), { code: '42501', severity: 'ERROR' }))
    expect(await failure(readPublicStoreSettingsNative(broken.queryable))).toMatchObject({ category: 'unavailable', sqlState: '42501' })
    expect(await failure(readStoreSettingsForOwnerNative(broken.queryable, owner))).toMatchObject({ category: 'unavailable', sqlState: '42501' })
  })
})
