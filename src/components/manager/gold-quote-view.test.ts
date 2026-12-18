// Fictional quotes only; none is a market price or an acquisition cost.
import { describe, expect, it } from 'vitest'
import { goldQuoteFreshness } from '@/domain/gold-quote'
import { QUOTE_TIME_ZONE_LABEL, formatQuoteInstant, formatUsdPerGram, karatLabel, quoteAgeLabel, revisionLabel, withTimeZone } from './gold-quote-view'

const NBSP = String.fromCharCode(0xa0)
describe('gold quote presentation', () => {
  it('formats the exact stored decimal in French with four places', () => {
    expect(formatUsdPerGram('70.1250')).toBe(`70,1250${NBSP}$US`)
    expect(formatUsdPerGram('100000.0000')).toBe(`100${NBSP}000,0000${NBSP}$US`)
    expect(formatUsdPerGram('0.0001')).toBe(`0,0001${NBSP}$US`)
    // Far beyond binary double precision: proves the string path, not a number.
    expect(formatUsdPerGram('9007199254740993.0001')).toBe(`9${NBSP}007${NBSP}199${NBSP}254${NBSP}740${NBSP}993,0001${NBSP}$US`)
  })

  it('shows instants in Europe/Paris like the rest of the Manager, in French and in English', () => {
    expect(formatQuoteInstant('2026-11-03T10:30:00.000Z')).toBe('3 nov. 2026, 11:30')
    expect(formatQuoteInstant('2026-07-03T10:30:00.000Z')).toBe('3 juil. 2026, 12:30')
    expect(formatQuoteInstant('2026-11-03T10:30:00.000Z', 'ar')).toBe('3 nov. 2026, 11:30')
    expect(formatQuoteInstant('2026-11-03T10:30:00.000Z', 'en').replace(/\u202f/g, ' ')).toBe('Nov 3, 2026, 11:30 AM')
    expect(formatQuoteInstant('2026-07-03T10:30:00.000Z', 'en').replace(/\u202f/g, ' ')).toBe('Jul 3, 2026, 12:30 PM')
  })

  it('labels every time with its time zone, so none reads as UAE local time', () => {
    expect(QUOTE_TIME_ZONE_LABEL).toBe('heure de Paris')
    expect(withTimeZone(formatQuoteInstant('2026-11-03T10:30:00.000Z'))).toBe('3 nov. 2026, 11:30 (heure de Paris)')
  })

  it('dates a quote by whole days and marks one older than seven days stale', () => {
    // Entered 3 Nov 10:30: 7 days and 30 minutes before 10 Nov 11:00 (stale); entered 2 Nov 08:00: 8 days (stale).
    expect(goldQuoteFreshness('2026-11-03T10:30:00.000Z', '2026-11-10T11:00:00.000Z')).toEqual({ ageDays: 7, stale: true })
    expect(goldQuoteFreshness('2026-11-02T08:00:00.000Z', '2026-11-10T11:00:00.000Z')).toEqual({ ageDays: 8, stale: true })
    expect(goldQuoteFreshness('2026-11-03T10:30:00.000Z', '2026-11-04T10:00:00.000Z')).toEqual({ ageDays: 0, stale: false })
    expect([0, 1, 9].map(quoteAgeLabel)).toEqual(['il y a moins d’un jour', 'il y a 1 jour', 'il y a 9 jours'])
  })

  it('labels a karat and a revision', () => {
    expect(karatLabel(22)).toBe('Or 22 carats')
    expect(revisionLabel(3)).toBe('Révision 3')
  })
})
