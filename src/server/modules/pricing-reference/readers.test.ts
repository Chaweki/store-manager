// The reference-data reads without a database: the owner-only check before any statement, one statement per read,
// strict row parsing and the chain invariants (fail closed), the active-rate statuses, the store increments and the
// « Périmé » rule. Their SQL against PostgreSQL is outside these unit tests.
import { describe, expect, it } from 'vitest'

import { ownerPrincipalFrom, type OwnerPrincipal } from '../../auth/owner-principal'
import type { Queryable } from '../../db/queryable'
import { NativeOperationError } from '../../security/native-error'
import { RATE_DIRECTION } from '../../../domain/exchange-rate'
import {
  ACTIVE_EXCHANGE_RATE_SQL, EXCHANGE_RATE_FRESHNESS_DAYS, EXCHANGE_RATE_HISTORY_SQL, exchangeRateChains, exchangeRateFreshness, exchangeRateFromRow,
  rateEntryBindingOf, readActiveExchangeRateNative, readExchangeRatesNative,
} from './exchange-rates'
import { RATE_PROFILE_HISTORY_SQL, isActiveProfile, profileBindingOf, readRateProfilesNative } from './profiles'
import {
  CURRENT_STORE_RULES_SQL, STORE_RULES_HISTORY_SQL, isStoreIncrement, readCurrentStoreRulesNative, readIncrements, readStoreRulesNative,
  storeIncrementFor, storeRulesBindingFor,
} from './store-rules'

const PRINCIPAL = ownerPrincipalFrom({ collection: 'users', role: 'owner', active: true, id: 7 })!
const FORGED = { kind: 'owner', userId: 7 } as unknown as OwnerPrincipal
const T1 = '2026-12-01T09:00:00.000Z'
const T2 = '2026-12-02T09:00:00.000Z'
const EMAIL = 'owner@demo.invalid'

function recordingDb(rows: unknown[] | Error) {
  const calls: Array<{ text: string; values: unknown[] | undefined }> = []
  const db: Queryable = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values })
      if (rows instanceof Error) throw rows
      return { rows }
    },
  }
  return { db, calls }
}

const profileRow = (overrides: Record<string, unknown> = {}) => ({
  id: 3, kind: 'supplier', label: 'Fournisseur fictif', created_at: T1, author_id: 7, author_email: EMAIL,
  deactivated_at: null, deactivated_by_id: null, deactivated_by_email: null, ...overrides,
})
const rateRow = (overrides: Record<string, unknown> = {}) => ({
  id: 10, profile_id: 3, base_currency: 'USD', quote_currency: 'DZD', rate: '134.5000000000', revision: 1, supersedes_id: null,
  superseded_at: null, created_at: T1, author_id: 7, author_email: EMAIL, ...overrides,
})
const prefixed = (row: Record<string, unknown>, prefix: string) => Object.fromEntries(Object.entries(row).map(([key, value]) => [`${prefix}${key}`, value]))
const NO_RATE = prefixed(Object.fromEntries(Object.keys(rateRow()).map((key) => [key, null])), 'rate_')
const rulesRow = (overrides: Record<string, unknown> = {}) => ({
  id: 5, revision: 1, increments: '{"DZD": 1000, "EUR": 5}', supersedes_id: null, superseded_at: null, created_at: T1, author_id: 7, author_email: EMAIL, ...overrides,
})

async function refusal(read: Promise<unknown>): Promise<NativeOperationError> {
  const error = await read.then(() => null, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(NativeOperationError)
  return error as NativeOperationError
}

describe('rate profiles (« sources de taux »)', () => {
  it('reads every profile with one statement, its author and its deactivation', async () => {
    const { db, calls } = recordingDb([profileRow(), profileRow({ id: 4, kind: 'official', deactivated_at: T2, deactivated_by_id: 8, deactivated_by_email: 'other@demo.invalid' })])
    const [active, deactivated] = await readRateProfilesNative(db, PRINCIPAL)
    expect(calls).toEqual([{ text: RATE_PROFILE_HISTORY_SQL, values: undefined }])
    expect(active).toEqual({ id: 3, kind: 'supplier', label: 'Fournisseur fictif', createdAt: T1, createdBy: { id: 7, label: EMAIL }, deactivation: null })
    expect(deactivated.deactivation).toEqual({ at: T2, by: { id: 8, label: 'other@demo.invalid' } })
    expect([isActiveProfile(active), isActiveProfile(deactivated)]).toEqual([true, false])
    expect(profileBindingOf(active)).toEqual({ profileId: 3, kind: 'supplier', label: 'Fournisseur fictif' })
    expect(Object.isFrozen(active)).toBe(true)
  })

  it('refuses the whole read for one malformed row or an order that is not by id (unreadable)', async () => {
    const malformed = [
      profileRow({ id: 0 }), profileRow({ kind: 'bank' }), profileRow({ label: ' x' }), profileRow({ label: 'é' }), profileRow({ created_at: '2026-12-01 09:00:00+00' }),
      profileRow({ author_id: null, author_email: null }), profileRow({ deactivated_at: T2 }), profileRow({ deactivated_by_id: 8, deactivated_by_email: EMAIL }),
      profileRow({ deactivated_at: T2, deactivated_by_id: 8, deactivated_by_email: null }), null, [profileRow()],
    ]
    for (const row of malformed) {
      const error = await refusal(readRateProfilesNative(recordingDb([row]).db, PRINCIPAL))
      expect(error.category, JSON.stringify(row)).toBe('unreadable')
    }
    expect((await refusal(readRateProfilesNative(recordingDb([profileRow({ id: 4 }), profileRow({ id: 3 })]).db, PRINCIPAL))).category).toBe('unreadable')
  })

  it('refuses a forged principal before any statement, and answers a driver failure as unavailable without its text', async () => {
    const { db, calls } = recordingDb([])
    expect((await refusal(readRateProfilesNative(db, FORGED))).category).toBe('forbidden')
    expect(calls).toEqual([])
    const failed = await refusal(readRateProfilesNative(recordingDb(new Error('password=hunter2')).db, PRINCIPAL))
    expect(failed.category).toBe('unavailable')
    expect(JSON.stringify(failed) + String(failed)).not.toContain('hunter2')
  })
})

describe('exchange rates', () => {
  const chain = [
    rateRow(),
    rateRow({ id: 11, base_currency: 'EUR', quote_currency: 'USD', rate: '1.0800000000' }),
    rateRow({ id: 12, revision: 2, supersedes_id: 10, rate: '135.0000000000', created_at: T2 }),
  ]

  it('reads every entry with one statement and groups the chains, each with its head', async () => {
    const first = recordingDb([{ ...chain[0], superseded_at: T2 }, chain[1], chain[2]])
    const rates = await readExchangeRatesNative(first.db, PRINCIPAL)
    expect(first.calls).toEqual([{ text: EXCHANGE_RATE_HISTORY_SQL, values: undefined }])
    expect(rates[2]).toEqual({ id: 12, profileId: 3, base: 'USD', quote: 'DZD', rate: '135.0000000000', revision: 2, supersedes: 10, supersededAt: null, createdAt: T2, createdBy: { id: 7, label: EMAIL } })
    const chains = exchangeRateChains(rates)!
    expect(chains.map((entry) => [entry.base, entry.quote, entry.head.id, entry.entries.map((rate) => rate.id)])).toEqual([['USD', 'DZD', 12, [10, 12]], ['EUR', 'USD', 11, [11]]])
    expect(rateEntryBindingOf(rates[2])).toEqual({ rateEntryId: 12, revision: 2, base: 'USD', quote: 'DZD', rate: '135.0000000000', direction: RATE_DIRECTION })
  })

  it('refuses malformed rows: a non-canonical or out-of-range rate, one currency twice, an unknown currency, an inconsistent first revision', () => {
    for (const row of [
      rateRow({ rate: '134.5' }), rateRow({ rate: '0.0000000000' }), rateRow({ rate: '1000000000.0000000001' }), rateRow({ rate: 134.5 }),
      rateRow({ quote_currency: 'USD' }), rateRow({ base_currency: 'GBP' }), rateRow({ supersedes_id: 9 }), rateRow({ revision: 2 }),
      rateRow({ superseded_at: 'yesterday' }), rateRow({ author_email: null }), rateRow({ profile_id: null }),
    ]) {
      expect(() => exchangeRateFromRow(row), JSON.stringify(row)).toThrow()
    }
  })

  it('refuses a broken chain: two heads, a missing revision, a supersession of another entry, ids out of order', async () => {
    const broken = [
      [chain[0], chain[2]], // the first entry was never superseded: two heads
      [{ ...chain[0], superseded_at: T2 }], // no head
      [{ ...chain[0], superseded_at: T2 }, rateRow({ id: 12, revision: 3, supersedes_id: 10 })],
      [{ ...chain[0], superseded_at: T2 }, rateRow({ id: 11, profile_id: 4, superseded_at: T2 }), rateRow({ id: 12, revision: 2, supersedes_id: 11 })],
      [chain[1], { ...chain[0], superseded_at: T2 }],
    ]
    for (const rows of broken) {
      expect((await refusal(readExchangeRatesNative(recordingDb(rows).db, PRINCIPAL))).category, JSON.stringify(rows)).toBe('unreadable')
    }
  })

  it('reads one profile\'s active entry for a pair: found, profile_not_found, profile_deactivated, rate_unavailable', async () => {
    const found = recordingDb([{ ...profileRow(), ...prefixed(rateRow(), 'rate_') }])
    const answer = await readActiveExchangeRateNative(found.db, PRINCIPAL, 3, 'USD', 'DZD')
    expect(found.calls).toEqual([{ text: ACTIVE_EXCHANGE_RATE_SQL, values: [3, 'USD', 'DZD'] }])
    expect(answer).toMatchObject({ status: 'found', profile: { id: 3 }, rate: { id: 10, rate: '134.5000000000' } })
    expect(await readActiveExchangeRateNative(recordingDb([]).db, PRINCIPAL, 3, 'USD', 'DZD')).toEqual({ status: 'profile_not_found' })
    expect(await readActiveExchangeRateNative(recordingDb([{ ...profileRow(), ...NO_RATE }]).db, PRINCIPAL, 3, 'USD', 'DZD')).toMatchObject({ status: 'rate_unavailable', profile: { id: 3 } })
    const deactivated = { ...profileRow({ deactivated_at: T2, deactivated_by_id: 7, deactivated_by_email: EMAIL }), ...prefixed(rateRow(), 'rate_') }
    expect(await readActiveExchangeRateNative(recordingDb([deactivated]).db, PRINCIPAL, 3, 'USD', 'DZD')).toMatchObject({ status: 'profile_deactivated', profile: { id: 3 } })
  })

  it('refuses rows that do not answer the question asked, and bad arguments or a forged principal before any statement', async () => {
    const unreadable = [
      [{ ...profileRow(), ...prefixed(rateRow(), 'rate_') }, { ...profileRow(), ...prefixed(rateRow(), 'rate_') }],
      [{ ...profileRow({ id: 4 }), ...NO_RATE }],
      [{ ...profileRow(), ...prefixed(rateRow({ quote_currency: 'EUR' }), 'rate_') }],
      [{ ...profileRow(), ...prefixed(rateRow({ profile_id: 4 }), 'rate_') }],
      [{ ...profileRow(), ...prefixed(rateRow({ superseded_at: T2 }), 'rate_') }],
      [{ ...profileRow(), ...NO_RATE, rate_rate: '1.0000000000' }],
      [profileRow()],
    ]
    for (const rows of unreadable) {
      expect((await refusal(readActiveExchangeRateNative(recordingDb(rows).db, PRINCIPAL, 3, 'USD', 'DZD'))).category, JSON.stringify(rows)).toBe('unreadable')
    }
    const { db, calls } = recordingDb([])
    for (const [profile, base, quote] of [[0, 'USD', 'DZD'], [2 ** 31, 'USD', 'DZD'], [3, 'USD', 'USD'], [3, 'GBP', 'DZD']] as const) {
      expect((await refusal(readActiveExchangeRateNative(db, PRINCIPAL, profile, base as never, quote as never))).category).toBe('invalid')
    }
    expect((await refusal(readActiveExchangeRateNative(db, FORGED, 3, 'USD', 'DZD'))).category).toBe('forbidden')
    expect(calls).toEqual([])
  })

  it('marks a rate « Périmé » once it is older than 7 days, as the gold quotes do, and never blocks', () => {
    expect(EXCHANGE_RATE_FRESHNESS_DAYS).toBe(7)
    expect(exchangeRateFreshness(T1, '2026-12-08T09:00:00.000Z')).toEqual({ ageDays: 7, stale: false })
    expect(exchangeRateFreshness(T1, '2026-12-08T09:00:00.001Z')).toEqual({ ageDays: 7, stale: true })
    expect(exchangeRateFreshness(T1, T1)).toEqual({ ageDays: 0, stale: false })
    expect(exchangeRateFreshness('unknown', T1)).toBeNull()
  })
})

describe('store pricing rules', () => {
  it('reads the history (one unbroken chain, or none) and the current revision', async () => {
    const history = recordingDb([rulesRow({ superseded_at: T2 }), rulesRow({ id: 6, revision: 2, supersedes_id: 5, increments: '{"USD": 50}', created_at: T2 })])
    const revisions = await readStoreRulesNative(history.db, PRINCIPAL)
    expect(history.calls).toEqual([{ text: STORE_RULES_HISTORY_SQL, values: undefined }])
    expect(revisions[0].increments).toEqual({ EUR: 5, DZD: 1000 })
    expect(Object.keys(revisions[0].increments)).toEqual(['EUR', 'DZD'])
    expect(revisions[1]).toEqual({ id: 6, revision: 2, increments: { USD: 50 }, supersedes: 5, supersededAt: null, createdAt: T2, createdBy: { id: 7, label: EMAIL } })
    expect(await readStoreRulesNative(recordingDb([]).db, PRINCIPAL)).toEqual([])

    const current = recordingDb([rulesRow()])
    const revision = await readCurrentStoreRulesNative(current.db, PRINCIPAL)
    expect(current.calls).toEqual([{ text: CURRENT_STORE_RULES_SQL, values: undefined }])
    expect(revision?.id).toBe(5)
    expect(await readCurrentStoreRulesNative(recordingDb([]).db, PRINCIPAL)).toBeNull()
  })

  it('refuses malformed increments, a broken chain, and more than one current or a superseded current revision', async () => {
    for (const increments of ['{"GBP": 5}', '{"EUR": 0}', '{"EUR": 1000001}', '{"EUR": 2.5}', '{"EUR": "5"}', '[]', 'null', 'not json', null]) {
      expect((await refusal(readStoreRulesNative(recordingDb([rulesRow({ increments })]).db, PRINCIPAL))).category, String(increments)).toBe('unreadable')
    }
    for (const rows of [[rulesRow(), rulesRow({ id: 6, revision: 2, supersedes_id: 5 })], [rulesRow({ superseded_at: T2 })], [rulesRow({ revision: 2 })], [rulesRow({ supersedes_id: 4 })]]) {
      expect((await refusal(readStoreRulesNative(recordingDb(rows).db, PRINCIPAL))).category, JSON.stringify(rows)).toBe('unreadable')
    }
    for (const rows of [[rulesRow(), rulesRow({ id: 6, revision: 2, supersedes_id: 5 })], [rulesRow({ superseded_at: T2 })]]) {
      expect((await refusal(readCurrentStoreRulesNative(recordingDb(rows).db, PRINCIPAL))).category).toBe('unreadable')
    }
    const { db, calls } = recordingDb([])
    expect((await refusal(readStoreRulesNative(db, FORGED))).category).toBe('forbidden')
    expect((await refusal(readCurrentStoreRulesNative(db, FORGED))).category).toBe('forbidden')
    expect(calls).toEqual([])
  })

  it('gives each currency its increment (1 when unnamed or with no revision) and the draft binding, by value', async () => {
    const revision = (await readCurrentStoreRulesNative(recordingDb([rulesRow({ revision: 2, supersedes_id: 4 })]).db, PRINCIPAL))!
    expect([storeIncrementFor(revision, 'DZD'), storeIncrementFor(revision, 'AED'), storeIncrementFor(null, 'EUR')]).toEqual([1000, 1, 1])
    expect(storeRulesBindingFor(null, 'DZD')).toEqual({ kind: 'none', increment: 1 })
    expect(storeRulesBindingFor(revision, 'DZD')).toEqual({ kind: 'revision', revisionId: 5, revision: 2, increment: 1000 })
    expect(storeRulesBindingFor(revision, 'USD')).toEqual({ kind: 'revision', revisionId: 5, revision: 2, increment: 1 })
  })

  it('bounds an increment from 1 to 10^(e + 4) minor units and validates an increments object strictly', () => {
    expect([isStoreIncrement('EUR', 1), isStoreIncrement('EUR', 1_000_000), isStoreIncrement('EUR', 1_000_001), isStoreIncrement('EUR', 0), isStoreIncrement('EUR', 1.5), isStoreIncrement('EUR', '5')])
      .toEqual([true, true, false, false, false, false])
    expect(readIncrements({})).toEqual({})
    expect(readIncrements({ DZD: 2, AED: 3, USD: 4, EUR: 5 })).toEqual({ EUR: 5, USD: 4, AED: 3, DZD: 2 })
    expect(Object.keys(readIncrements({ DZD: 2, EUR: 5 })!)).toEqual(['EUR', 'DZD'])
    for (const value of [null, [], 'EUR', { EUR: 5, eur: 5 }, { EUR: Number.NaN }, Object.assign(Object.create({ EUR: 5 }), {})]) expect(readIncrements(value), JSON.stringify(value)).toBeNull()
  })
})
