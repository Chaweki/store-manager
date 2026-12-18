import { describe, expect, it } from 'vitest'

import { countByStatus, countJewels, formatModified, formatPrice, missingCollectionFilter, noResultsCopy, publicationStatusLabel } from './product-list-format'

describe('product-list statuses and counts', () => {
  it('names the owner\'s four statuses', () => {
    expect(publicationStatusLabel({ kind: 'published', missing: 0 })).toBe('Publié')
    expect(publicationStatusLabel({ kind: 'published-pending', missing: 0 })).toBe('Publié · modifications en brouillon')
    expect(publicationStatusLabel({ kind: 'published-pending', missing: 2 })).toBe('Publié · modifications en brouillon')
    expect(publicationStatusLabel({ kind: 'draft', missing: 0 })).toBe('Brouillon')
    expect(publicationStatusLabel({ kind: 'incomplete', missing: 3 })).toBe('À compléter · 3')
  })

  it('states the counts with French plurals', () => {
    expect(countByStatus({ total: 6, published: 4, draft: 1, incomplete: 1 })).toBe('4 publiés · 1 brouillon · 1 à compléter')
    expect(countByStatus({ total: 5, published: 0, draft: 2, incomplete: 3 })).toBe('0 publié · 2 brouillons · 3 à compléter')
  })
})

describe('product-list formats', () => {
  it('formats the stored EUR price without conversion and reports a missing price', () => {
    expect(formatPrice(290000, 'EUR')).toBe('2 900,00 €')
    expect(formatPrice(null, 'EUR')).toBeNull()
    expect(formatPrice(1000, null)).toBeNull()
    expect(formatPrice(1000, 'DZD')).toContain('10,00')
    expect(formatPrice(1000, 'USD')).toContain('10,00')
    expect(formatPrice(1000, 'AED')).toContain('10,00')
    expect(formatPrice(1000, 'JPY')).toBeNull()
    expect(formatPrice(Number.MAX_SAFE_INTEGER + 1, 'EUR')).toBeNull()
  })

  it('keeps every digit and the exact cents of seven-digit and larger prices (review, LL-17)', () => {
    expect(formatPrice(1, 'EUR')).toBe('0,01\u00a0€')
    expect(formatPrice(123456789, 'EUR')).toBe('1\u202f234\u202f567,89\u00a0€')
    expect(formatPrice(123456789012, 'EUR')).toBe('1\u202f234\u202f567\u202f890,12\u00a0€')
    // Number.MAX_SAFE_INTEGER cents: dividing by 100 in floating point showed "…409,90 €".
    expect(formatPrice(Number.MAX_SAFE_INTEGER, 'EUR')).toBe('90\u202f071\u202f992\u202f547\u202f409,91\u00a0€')
    expect(formatPrice(3518437208883299, 'EUR')).toBe('35\u202f184\u202f372\u202f088\u202f832,99\u00a0€')
  })

  it('says Aujourd’hui and Hier by the Paris calendar day, then a short date, with the Paris time', () => {
    const now = new Date('2026-10-29T21:30:00Z') // 22:30 in Paris (CET)
    expect(formatModified('2026-10-29T09:42:00Z', now)).toEqual({ date: 'Aujourd’hui', time: '10:42' })
    expect(formatModified('2026-10-28T17:30:00Z', now)).toEqual({ date: 'Hier', time: '18:30' })
    expect(formatModified('2026-10-27T15:48:00Z', now)).toEqual({ date: '27 oct.', time: '16:48' })
    expect(formatModified('2025-12-24T13:20:00Z', now)).toEqual({ date: '24 déc. 2025', time: '14:20' })
  })

  it('uses the Paris day, not the UTC day, around midnight and across the DST change', () => {
    // 23:30 UTC on 28 Oct is 00:30 on 29 Oct in Paris (CET, after the 25 Oct change).
    expect(formatModified('2026-10-28T23:30:00Z', new Date('2026-10-29T08:00:00Z'))).toEqual({ date: 'Aujourd’hui', time: '00:30' })
    // 22:30 UTC on 24 Oct is 00:30 on 25 Oct in Paris (CEST); "now" is 26 Oct in Paris.
    expect(formatModified('2026-10-24T22:30:00Z', new Date('2026-10-26T10:00:00Z'))).toEqual({ date: 'Hier', time: '00:30' })
  })

  it('returns null for a missing or invalid date', () => {
    const now = new Date('2026-10-29T12:00:00Z')
    expect(formatModified(null, now)).toBeNull()
    expect(formatModified(undefined, now)).toBeNull()
    expect(formatModified('not a date', now)).toBeNull()
  })

  it('counts jewels in French', () => {
    expect(countJewels(0)).toBe('0 bijou')
    expect(countJewels(1)).toBe('1 bijou')
    expect(countJewels(27)).toBe('27 bijoux')
  })

  it('words no results as drawn with a search and as the owner approved without one (Q-11)', () => {
    const base = { q: '', collection: null, status: 'all', sort: 'recent', page: 1 } as const
    expect(noResultsCopy({ ...base, q: 'saphir', status: 'published' }, undefined)).toEqual({ title: 'Aucun bijou ne correspond à «\u00a0saphir\u00a0»', text: 'Vérifiez l’orthographe, cherchez une référence, ou retirez le filtre «\u00a0publiés\u00a0».' })
    expect(noResultsCopy({ ...base, q: 'saphir' }, undefined)).toEqual({ title: 'Aucun bijou ne correspond à «\u00a0saphir\u00a0»', text: 'Vérifiez l’orthographe ou cherchez une référence.' })
    expect(noResultsCopy({ ...base, q: 'saphir', status: 'draft', collection: 4 }, 'Mariage')).toEqual({ title: 'Aucun bijou ne correspond à «\u00a0saphir\u00a0»', text: 'Vérifiez l’orthographe, cherchez une référence, ou retirez les filtres «\u00a0brouillons\u00a0» et «\u00a0Mariage\u00a0».' })
    expect(noResultsCopy({ ...base, collection: 4 }, 'Mariage')).toEqual({ title: 'Aucun bijou ne correspond à ces filtres', text: 'Retirez un filtre ou effacez-les tous.' })
    expect(noResultsCopy({ ...base, status: 'published' }, undefined)).toEqual({ title: 'Aucun bijou ne correspond à ces filtres', text: 'Retirez un filtre ou effacez-les tous.' })
    // Review: a deleted collection in the URL is named as such, not left out.
    expect(noResultsCopy({ ...base, q: 'saphir', collection: 999 }, missingCollectionFilter).text).toBe('Vérifiez l’orthographe, cherchez une référence, ou retirez le filtre «\u00a0collection introuvable\u00a0».')
    expect(noResultsCopy({ ...base, q: 'saphir', status: 'draft', collection: 999 }, missingCollectionFilter).text).toBe('Vérifiez l’orthographe, cherchez une référence, ou retirez les filtres «\u00a0brouillons\u00a0» et «\u00a0collection introuvable\u00a0».')
  })
})
