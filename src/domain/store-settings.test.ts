// The store settings' stored form and the owner's input.
import { describe, expect, it } from 'vitest'

import { down, up } from '../migrations/20261120_120000_m8_store_settings'
import { isStoredStoreSettings, STORE_SETTINGS_FIELDS, STORED_PATTERNS, validateStoreSettingsInput, type StoreSettingsValues } from './store-settings'

const EMPTY: StoreSettingsValues = { nameFr: 'Maison Ondaine', nameAr: null, whatsapp: null, enquiryEmail: null, appointmentUrl: null }

function accepted(input: unknown): StoreSettingsValues {
  const result = validateStoreSettingsInput(input)
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.problems)}`)
  expect(isStoredStoreSettings(result.values)).toBe(true)
  return result.values
}

function problems(input: unknown) {
  const result = validateStoreSettingsInput(input)
  if (result.ok) throw new Error('accepted')
  return result.problems
}

describe('store settings input', () => {
  it('normalizes a complete input: NFC, trimmed names, E.164, the URL as parsed', () => {
    expect(accepted({
      nameFr: '  Maison Ondaíne ', nameAr: ' دار أوندين　', whatsapp: ' +213 (555) 12-34.56 ',
      enquiryEmail: ' Contact.Shop+web@Example.COM ', appointmentUrl: ' https://Calendly.com/maison-ondaine?lang=fr#rdv ',
    })).toEqual({
      nameFr: 'Maison Ondaíne', nameAr: 'دار أوندين', whatsapp: '+213555123456',
      enquiryEmail: 'Contact.Shop+web@Example.COM', appointmentUrl: 'https://calendly.com/maison-ondaine?lang=fr#rdv',
    })
    expect(accepted({ nameFr: 'Maison Ondaine', whatsapp: '00213555123456', appointmentUrl: 'https://exämple.com/a b' }))
      .toMatchObject({ whatsapp: '+213555123456', appointmentUrl: 'https://xn--exmple-cua.com/a%20b' })
    expect(accepted({ nameFr: 'B', appointmentUrl: 'https://rdv.example.com:8443' })).toMatchObject({ appointmentUrl: 'https://rdv.example.com:8443/' })
  })

  it('stores an empty, blank or absent optional value as not configured; the French name is required', () => {
    expect(accepted({ nameFr: 'Maison Ondaine', nameAr: '', whatsapp: '   ', enquiryEmail: null })).toEqual(EMPTY)
    expect(accepted({ nameFr: 'Maison Ondaine' })).toEqual(EMPTY)
    for (const nameFr of ['', '   ', null, undefined]) expect(problems({ ...EMPTY, nameFr })).toEqual({ nameFr: 'required' })
    for (const input of [null, undefined, 'Maison', 42, ['Maison']]) expect(problems(input)).toMatchObject({ nameFr: 'required' })
  })

  it('counts name lengths in code points, up to 40, and refuses control, separator and bidirectional control characters', () => {
    expect(accepted({ nameFr: 'é'.repeat(40) }).nameFr).toHaveLength(40)
    expect(accepted({ nameFr: '💎'.repeat(40) }).nameFr).toBe('💎'.repeat(40))
    expect(problems({ nameFr: 'é'.repeat(41) })).toEqual({ nameFr: 'too-long' })
    expect(problems({ nameFr: 'Maison', nameAr: 'م'.repeat(41) })).toEqual({ nameAr: 'too-long' })
    for (const bad of ['Maison\nOndaine', 'Maison\tOndaine', 'Mai\u0000son', 'Mai\u0085son', 'Mai son', '‮enisaM', 'Mai⁦son']) {
      expect(problems({ nameFr: bad }), JSON.stringify(bad)).toEqual({ nameFr: 'characters' })
    }
    // The marks Arabic text uses are allowed.
    expect(accepted({ nameFr: 'Maison', nameAr: 'دار‏أوندين' }).nameAr).toBe('دار‏أوندين')
    for (const value of [42, true, { a: 1 }, ['x']]) expect(problems({ nameFr: 'Maison', whatsapp: value })).toEqual({ whatsapp: 'characters' })
  })

  it('requires an international WhatsApp number of 8 to 15 digits', () => {
    expect(problems({ nameFr: 'M', whatsapp: '0555 12 34 56' })).toEqual({ whatsapp: 'whatsapp-country-code' })
    for (const bad of ['+0555123456', '+1234567', `+${'1'.repeat(16)}`, '+213 abc', '++213555123456', '213+555123456', '+', '00']) {
      expect(problems({ nameFr: 'M', whatsapp: bad }), bad).toEqual({ whatsapp: 'whatsapp-format' })
    }
    expect(accepted({ nameFr: 'M', whatsapp: '+12345678' }).whatsapp).toBe('+12345678')
    expect(accepted({ nameFr: 'M', whatsapp: `+${'9'.repeat(15)}` }).whatsapp).toBe(`+${'9'.repeat(15)}`)
  })

  it('accepts a plain ASCII e-mail address only', () => {
    for (const bad of ['contact', 'contact@', '@example.com', 'contact@example', 'mailto:contact@example.com', 'a..b@example.com', '.a@example.com',
      'a.@example.com', 'contact@exämple.com', 'contact@-example.com', 'con tact@example.com', 'a@b@example.com', `${'a'.repeat(65)}@example.com`]) {
      expect(problems({ nameFr: 'M', enquiryEmail: bad }), bad).toEqual({ enquiryEmail: 'email-format' })
    }
    expect(problems({ nameFr: 'M', enquiryEmail: `a@${'b'.repeat(250)}.com` })).toEqual({ enquiryEmail: 'too-long' })
    expect(accepted({ nameFr: 'M', enquiryEmail: `${'a'.repeat(64)}@example.com` }).enquiryEmail).toBe(`${'a'.repeat(64)}@example.com`)
  })

  it('accepts an absolute https link to a DNS host, without credentials, up to 500 characters', () => {
    for (const bad of ['http://example.com/', 'ftp://example.com/', 'javascript:alert(1)', 'data:text/html,x', 'www.example.com', 'example.com/rdv', '//example.com/']) {
      expect(problems({ nameFr: 'M', appointmentUrl: bad }), bad).toEqual({ appointmentUrl: 'url-https' })
    }
    for (const bad of ['https://localhost/', 'https://127.0.0.1/', 'https://[::1]/', 'https://example/', 'https://exa_mple.com/', 'https://']) {
      expect(problems({ nameFr: 'M', appointmentUrl: bad }), bad).toEqual({ appointmentUrl: 'url-format' })
    }
    expect(problems({ nameFr: 'M', appointmentUrl: 'https://user:secret@example.com/' })).toEqual({ appointmentUrl: 'url-credentials' })
    expect(problems({ nameFr: 'M', appointmentUrl: 'https://user@example.com/' })).toEqual({ appointmentUrl: 'url-credentials' })
    expect(problems({ nameFr: 'M', appointmentUrl: `https://example.com/${'a'.repeat(481)}` })).toEqual({ appointmentUrl: 'too-long' })
    expect(accepted({ nameFr: 'M', appointmentUrl: `https://example.com/${'a'.repeat(480)}` }).appointmentUrl).toHaveLength(500)
  })

  it('names every refused field at once', () => {
    expect(problems({ nameFr: '', nameAr: 'x\ny', whatsapp: '0555', enquiryEmail: 'x', appointmentUrl: 'http://x.com' })).toEqual({
      nameFr: 'required', nameAr: 'characters', whatsapp: 'whatsapp-country-code', enquiryEmail: 'email-format', appointmentUrl: 'url-https',
    })
  })
})

describe('store settings stored form', () => {
  it('is exactly the five fields, each as the table stores it', () => {
    expect(STORE_SETTINGS_FIELDS).toEqual(['nameFr', 'nameAr', 'whatsapp', 'enquiryEmail', 'appointmentUrl'])
    expect(isStoredStoreSettings(EMPTY)).toBe(true)
    expect(isStoredStoreSettings({ ...EMPTY, whatsapp: '+213555123456', enquiryEmail: 'a@example.com', appointmentUrl: 'https://example.com/' })).toBe(true)
    for (const bad of [
      null, [], 'x', { ...EMPTY, extra: 1 }, { nameFr: 'M', nameAr: null, whatsapp: null, enquiryEmail: null },
      { ...EMPTY, nameFr: ' Maison' }, { ...EMPTY, nameFr: '' }, { ...EMPTY, nameAr: '' }, { ...EMPTY, whatsapp: '0555123456' },
      { ...EMPTY, whatsapp: '+213 555' }, { ...EMPTY, enquiryEmail: 'a@b' }, { ...EMPTY, appointmentUrl: 'https://example.com' },
      { ...EMPTY, appointmentUrl: 'http://example.com/' }, { ...EMPTY, nameFr: 42 }, { ...EMPTY, whatsapp: undefined },
    ]) expect(isStoredStoreSettings(bad), JSON.stringify(bad)).toBe(false)
  })

  it('uses the CHECK constraints of the migration, character for character, and its defaults are today\'s store.ts', async () => {
    const sent: string[] = []
    await up({ db: { execute: async (query) => { sent.push(query.text) } } })
    expect(sent).toHaveLength(1)
    const text = sent[0]
    expect(text.split(`name_fr !~ '${STORED_PATTERNS.forbidden}'`)).toHaveLength(2)
    expect(text.split(`name_ar !~ '${STORED_PATTERNS.forbidden}'`)).toHaveLength(2)
    expect(text).toContain(`whatsapp ~ '${STORED_PATTERNS.whatsapp}'`)
    expect(text).toContain(`enquiry_email ~ '${STORED_PATTERNS.enquiryEmail}'`)
    expect(text).toContain(`appointment_url ~ '${STORED_PATTERNS.appointmentUrl}'`)
    expect(text).toContain('char_length(name_fr) BETWEEN 1 AND 40 AND name_fr = btrim(name_fr)')
    expect(text).toContain('char_length(enquiry_email) <= 254')
    expect(text).toContain("char_length(split_part(enquiry_email, '@', 1)) <= 64")
    expect(text).toContain('char_length(appointment_url) <= 500')
    expect(text).toContain("INSERT INTO public.store_settings (id, name_fr) VALUES (1, 'Maison Ondaine');")
    expect(text).not.toMatch(/CREATE TRIGGER|CREATE SEQUENCE|serial/i)
    const { store } = await import('../data/store')
    expect(store.name).toBe('Maison Ondaine')
    expect(Object.values(store.contact).every((contact) => contact.configured === false)).toBe(true)
  })

  it('rolls back only the original unsaved row: one row, the defaults, revision 1, never updated', async () => {
    const sent: string[] = []
    await down({ db: { execute: async (query) => { sent.push(query.text) } } })
    expect(sent).toHaveLength(1)
    const text = sent[0]
    expect(text).toContain('(SELECT count(*) FROM public.store_settings) <> 1 OR NOT EXISTS (SELECT 1 FROM public.store_settings WHERE id = 1 AND name_fr = \'Maison Ondaine\'')
    expect(text).toContain('AND name_ar IS NULL AND whatsapp IS NULL AND enquiry_email IS NULL AND appointment_url IS NULL AND revision = 1 AND updated_at = created_at)')
    expect(text.indexOf('RAISE EXCEPTION')).toBeLessThan(text.indexOf('DROP TABLE public.store_settings'))
  })
})
