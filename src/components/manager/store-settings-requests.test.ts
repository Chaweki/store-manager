// How the « Boutique » form reads the store-settings route's answers, and the texts it shows. Anything the
// route did not confirm is 'failed': the screen never claims a save. The route's own answers:
// src/cms/native-store-settings.ts.
import { describe, expect, it } from 'vitest'

import { STORE_SETTINGS_FIELDS, type StoreSettingsProblem } from '@/domain/store-settings'

import { problemText, refusalMessage, SAVED_MESSAGE, storeSettingsOutcome } from './store-settings-requests'

const SETTINGS = { nameFr: 'Maison Ondaine', nameAr: null, whatsapp: '+213555123456', enquiryEmail: null, appointmentUrl: 'https://example.com/rdv', revision: 5 }

describe('store-settings answers, as the form reads them', () => {
  it('takes a 200 only with the saved values in their stored form and a positive revision', () => {
    expect(storeSettingsOutcome(200, { settings: SETTINGS })).toEqual({ status: 'saved', settings: SETTINGS })
    for (const body of [null, {}, { settings: null }, { settings: { ...SETTINGS, revision: 0 } }, { settings: { ...SETTINGS, revision: '5' } }, { settings: { ...SETTINGS, whatsapp: '0555' } },
      { settings: { ...SETTINGS, extra: 1 } }, { settings: { ...SETTINGS, nameFr: '' } }]) {
      expect(storeSettingsOutcome(200, body), JSON.stringify(body)).toEqual({ status: 'failed' })
    }
  })

  it('reads each refusal by its status and exact text, keeping only known fields and problem codes', () => {
    expect(storeSettingsOutcome(400, { error: 'Invalid store settings', problems: { nameFr: 'required', whatsapp: 'whatsapp-format', extra: 'required', nameAr: 'made-up' } }))
      .toEqual({ status: 'invalid', problems: { nameFr: 'required', whatsapp: 'whatsapp-format' } })
    expect(storeSettingsOutcome(400, { error: 'Invalid store settings' })).toEqual({ status: 'invalid', problems: {} })
    expect(storeSettingsOutcome(409, { error: 'Store settings changed' })).toEqual({ status: 'stale' })
    expect(storeSettingsOutcome(401, { error: 'Sign in as the owner' })).toEqual({ status: 'signed-out' })
    expect(storeSettingsOutcome(503, { error: 'The Manager is temporarily unavailable. Please try again.' })).toEqual({ status: 'unavailable' })
    expect(storeSettingsOutcome(503, null)).toEqual({ status: 'unavailable' })
    for (const [status, body] of [[400, { error: 'Invalid origin' }], [409, null], [401, { error: 'x' }], [403, { error: 'Invalid origin' }], [500, { error: 'Unable to save store settings' }], [302, null]] as const) {
      expect(storeSettingsOutcome(status, body), `${status}`).toEqual({ status: 'failed' })
    }
  })

  it('has a French text for every field problem, and a title and text for every refusal', () => {
    const problems: StoreSettingsProblem[] = ['required', 'too-long', 'characters', 'whatsapp-format', 'whatsapp-country-code', 'email-format', 'url-format', 'url-https', 'url-credentials']
    for (const field of STORE_SETTINGS_FIELDS) for (const problem of problems) expect(problemText(field, problem), `${field} ${problem}`).toMatch(/^[A-ZÀ-Ö][^]*\.$/)
    expect(problemText('nameFr', 'too-long')).toBe('Le nom compte au plus 40 caractères.')
    expect(problemText('enquiryEmail', 'too-long')).toBe('L’adresse compte au plus 254 caractères.')
    expect(problemText('appointmentUrl', 'too-long')).toBe('Le lien compte au plus 500 caractères.')
    for (const status of ['stale', 'signed-out', 'unavailable', 'invalid-unnamed', 'failed'] as const) {
      const message = refusalMessage(status)
      expect(message.title.length, status).toBeGreaterThan(5)
      expect(message.text, status).toMatch(/\.$/)
    }
    // Nothing is claimed as saved: each refusal says so, except the unknown outcome, which says to check first.
    for (const status of ['stale', 'signed-out', 'unavailable', 'invalid-unnamed'] as const) expect(refusalMessage(status).text, status).toMatch(/pas enregistrées|Rien n’a été enregistré/)
    expect(refusalMessage('failed').text).toContain('Résultat inconnu')
  })

  it('confirms a save with where it shows, since the storefront and the preview read the settings', () => {
    expect(SAVED_MESSAGE).toEqual({ tone: 'success', title: 'Paramètres enregistrés',
      text: 'Le nom et les coordonnées sont enregistrés. Ils apparaissent au prochain chargement de l’aperçu de la vitrine et de la vitrine publique, si elle est ouverte.' })
    expect(SAVED_MESSAGE.text).not.toMatch(/pas encore|ne les affiche/)
  })
})
