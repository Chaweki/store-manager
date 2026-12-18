import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), currency: vi.fn(), settings: vi.fn(), redirect: vi.fn(), notFound: vi.fn() }))
vi.mock('@/cms/session', () => ({ ownerSession: mocks.session }))
vi.mock('@/cms/native-reads', () => ({ readStoreCurrency: mocks.currency, readStoreSettings: mocks.settings }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, notFound: mocks.notFound, useRouter: () => ({ refresh: () => undefined }) }))
// The page translates its attributes for the request's language (French without the cookie).
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children) }))
vi.mock('@/components/manager/ManagerShell', () => ({ ManagerShell: ({ children }: { children: ReactNode }) => createElement('main', null, children) }))

import { installationModes } from '@/components/manager/installation-modes'
import { scenes } from '@/data/scenes'
import { store } from '@/data/store'
import { LOCK_TIME_SECONDS, MAX_LOGIN_ATTEMPTS, MIN_PASSWORD_LENGTH, SESSION_LIFETIME_SECONDS } from '@/server/auth/policy'
import SettingsPage from './page'

// Every value the read-only settings page shows is the one the code
// uses: store.ts, scenes.ts, the authentication policy, the store-currency read
// and the installation modes. Fictional demonstration store.

const session = { db: {}, user: { role: 'owner' } }

async function markup(section?: string): Promise<string> {
  return renderToStaticMarkup(await SettingsPage({ params: Promise.resolve(section ? { section: [section] } : {}) }))
}

async function render(section?: string): Promise<string> {
  const html = await markup(section)
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '\'').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
}

/** "Label Value Source : source", as one row of the definition list reads. */
const row = (label: string, value: string, source: string) => ` ${label} ${value} Source : ${source} `

/** The saved store settings, fictional values. */
const SAVED = { nameFr: 'Maison Atlas fictive', nameAr: 'دار تجريبية', whatsapp: '+213555000001', enquiryEmail: 'contact@atlas.example.com', appointmentUrl: 'https://rdv.atlas.example.com/demo', revision: 4 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(session)
  mocks.currency.mockResolvedValue({ currency: 'USD' })
  mocks.settings.mockResolvedValue(SAVED)
  mocks.notFound.mockImplementation(() => { throw new Error('not found') })
  mocks.redirect.mockImplementation(() => { throw new Error('redirect') })
})

describe('settings values match the code', () => {
  it('edits the saved name and contacts in « Boutique », on the index and on its own section; the rest stays store.ts', async () => {
    for (const section of [undefined, 'boutique']) {
      const html = await markup(section)
      const text = await render(section)
      expect(mocks.settings).toHaveBeenLastCalledWith(session)
      // The five fields hold the saved values, each with its own language and direction.
      for (const [id, value] of Object.entries({ nameFr: SAVED.nameFr, nameAr: SAVED.nameAr, whatsapp: SAVED.whatsapp, enquiryEmail: SAVED.enquiryEmail, appointmentUrl: SAVED.appointmentUrl })) {
        expect(html, id).toMatch(new RegExp(`<input[^>]*id="store-settings-${id}"[^>]*value="${value.replace(/[.+]/g, '\\$&')}"`))
      }
      expect(html).toMatch(/<input[^>]*id="store-settings-nameFr"[^>]*lang="fr" dir="ltr"/)
      expect(html).toMatch(/<input[^>]*id="store-settings-nameAr"[^>]*lang="ar" dir="rtl"/)
      for (const [id, type] of [['whatsapp', 'tel'], ['enquiryEmail', 'email'], ['appointmentUrl', 'url']]) expect(html).toMatch(new RegExp(`<input[^>]*id="store-settings-${id}" type="${type}" dir="ltr"`))
      expect(text).toContain('Nom et coordonnées modifiables')
      expect(text).toContain(' Enregistrer ')
      // The contacts are stored, never wired: no WhatsApp, e-mail or appointment link anywhere on the page.
      expect(text).toContain('Démonstration : aucun contact n’est relié')
      expect(html).not.toMatch(/href="(https?:\/\/wa\.me|mailto:|https:\/\/rdv)/)
      // What stays in the code, read-only, with its source.
      expect(text).toContain(row('Langue par défaut', store.defaultLocale, 'store.ts'))
      expect(text).toContain(row('Fuseau horaire', store.timeZone, 'store.ts'))
      expect(text).toContain(row('Statut', store.isFictional ? 'Boutique fictive · démonstration' : 'Boutique', 'store.ts'))
      for (const contact of Object.values(store.contact)) expect(text).not.toContain(contact.label.fr)
      expect(text).not.toContain('Lecture seule Ces réglages')
    }
  })

  it('a settings read that fails shows them unavailable, never store.ts\'s values, and offers no form', async () => {
    mocks.settings.mockRejectedValueOnce(new Error('test'))
    const html = await markup('boutique')
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('Paramètres indisponibles')
    expect(text).toContain('Impossible de lire les paramètres. Rien n’a été modifié ; réessayez.')
    expect(html).not.toContain('<input')
    expect(html).not.toContain(store.name)
    expect(text).toContain(` Langue par défaut ${store.defaultLocale} Source : store.ts `)
    mocks.settings.mockRejectedValueOnce(new Error('test'))
    const identity = await render('identite')
    expect(identity).toContain(row('Nom de marque', 'Indisponible', 'Paramètres de la boutique'))
    expect(identity).not.toContain(store.name)
  })

  it('shows the brand name, the typography and the light scene palette', async () => {
    const text = await render('identite')
    expect(text).toContain(row('Nom de marque', SAVED.nameFr, 'Paramètres de la boutique'))
    expect(text).toContain(` ${SAVED.nameFr} Source : paramètres de la boutique · nom de marque `)
    expect(text).toContain(row('Typographie latine claire', `${store.typography.latin.light.display} / ${store.typography.latin.light.text}`, 'store.ts'))
    expect(text).toContain(row('Typographie latine sombre', `${store.typography.latin.dark.display} / ${store.typography.latin.dark.text}`, 'store.ts'))
    expect(scenes.length).toBeGreaterThan(0)
    for (const scene of scenes) expect(text).toContain(` ${scene.title.fr} ${scene.palette.light.swatch} Source : scenes.ts · palette claire `)
  })

  it('shows the store currency as read, no fixed reference currency, and each translation state', async () => {
    let text = await render('region')
    expect(mocks.currency).toHaveBeenCalledWith(session)
    expect(text).toContain(row('Devise de la boutique', 'USD', 'Configuration de la devise'))
    // store.ts's fixed currency is not shown next to the saved one.
    expect(text).not.toContain('Devise de référence de la vitrine')
    for (const [locale, status] of Object.entries(store.translationStatus)) expect(text).toContain(` ${locale.toUpperCase()} ${status} Source : store.ts · état de traduction `)
    // A failed or unknown read is reported, never guessed.
    mocks.currency.mockRejectedValueOnce(new Error('test'))
    text = await render('region')
    expect(text).toContain(row('Devise de la boutique', 'Indisponible', 'Configuration de la devise'))
    mocks.currency.mockResolvedValueOnce({ currency: 'XXX' })
    expect(await render('region')).toContain(row('Devise de la boutique', 'Indisponible', 'Configuration de la devise'))
  })

  it('shows the session role and the sign-in policy that native authentication enforces', async () => {
    const text = await render('compte')
    expect(text).toContain(row('Rôle', 'owner', 'Session propriétaire'))
    expect(text).toContain(row('Durée de session', `${SESSION_LIFETIME_SECONDS / 3600} h`, 'policy.ts'))
    expect(text).toContain(row('Tentatives de connexion', String(MAX_LOGIN_ATTEMPTS), 'policy.ts'))
    expect(text).toContain(row('Durée de verrouillage', `${LOCK_TIME_SECONDS / 60} min`, 'policy.ts'))
    expect(text).toContain(row('Longueur minimale du mot de passe', `${MIN_PASSWORD_LENGTH} caractères`, 'policy.ts'))
    // The policy itself, so a change to it is a visible, reviewed change here too.
    expect([SESSION_LIFETIME_SECONDS / 3600, MAX_LOGIN_ATTEMPTS, LOCK_TIME_SECONDS / 60, MIN_PASSWORD_LENGTH]).toEqual([8, 5, 15, 16])
    // The password change and the sign-out of other sessions, with the rule the server enforces.
    expect(text).toContain('Lecture seule, sauf la langue, l’apparence, le mot de passe et les sessions')
    // The language and the appearance of this browser (the three languages, Système by default) and where the choices
    // are kept.
    expect(text).toContain(' Langue et apparence Langue de l’interface English Français العربية ')
    expect(text).toContain(' Apparence Clair Sombre Système ')
    expect(text).toContain('Par défaut : Système.')
    expect(text).toContain('Enregistrés dans ce navigateur')
    expect(text).toContain(' Changer le mot de passe ')
    expect(text).toContain(`Au moins ${MIN_PASSWORD_LENGTH} caractères`)
    expect(text).toContain('Déconnecter les autres sessions…')
    expect(text).toContain('Déverrouillage et désactivation du compte : par l’opérateur de l’installation, pas depuis le Manager.')
  })

  it('shows the installation modes of this server', async () => {
    const text = await render('installation')
    const modes = installationModes(process.env)
    expect(text).toContain(row('Catalogue public', modes.catalog, 'Configuration du serveur'))
    expect(text).toContain(row('Source du catalogue', modes.source, 'Configuration du serveur'))
    expect(text).toContain(row('Stockage des photos', modes.storage, 'Configuration du serveur'))
  })

  it('stays read-only outside « Compte et sécurité » and « Boutique », reads each setting only for its sections, and refuses unknown sections', async () => {
    for (const section of ['identite', 'region', 'installation']) {
      const text = await render(section)
      expect(text, section).toContain('Lecture seule Ces réglages sont affichés pour consultation. Aucune modification ne peut être enregistrée ici.')
      expect(text, section).not.toContain('Changer le mot de passe')
    }
    mocks.currency.mockClear()
    await render('compte')
    expect(mocks.currency).not.toHaveBeenCalled()
    mocks.settings.mockClear()
    for (const section of ['region', 'compte', 'installation']) await render(section)
    expect(mocks.settings).not.toHaveBeenCalled()
    await expect(render('inconnu')).rejects.toThrow('not found')
    await expect(SettingsPage({ params: Promise.resolve({ section: ['compte', 'plus'] }) })).rejects.toThrow('not found')
    mocks.session.mockResolvedValue(null)
    await expect(render('compte')).rejects.toThrow('redirect')
  })
})
