'use client'

import Link from 'next/link'
import { useId, useState, type FormEvent, type ReactNode } from 'react'

import { STORE_NAME_MAX, STORE_SETTINGS_FIELDS, validateStoreSettingsInput, type StoreSettingsField, type StoreSettingsProblem } from '@/domain/store-settings'

import { problemText, refusalMessage, SAVED_MESSAGE, storeSettingsOutcome, type RefusalStatus, type SavedStoreSettings, type StoreSettingsOutcome } from './store-settings-requests'
import { Button, buttonClassName } from './v2/Button'
import { Alert, type AlertTone } from './v2/Feedback'
import { ArabicField, TextField } from './v2/Field'
import { T } from './i18n/T'

type Entries = Record<StoreSettingsField, string>
type Message = { readonly tone: AlertTone; readonly title: string; readonly text: string; readonly status: RefusalStatus | 'saved' }

const entriesOf = (settings: SavedStoreSettings): Entries => ({
  nameFr: settings.nameFr, nameAr: settings.nameAr ?? '', whatsapp: settings.whatsapp ?? '', enquiryEmail: settings.enquiryEmail ?? '', appointmentUrl: settings.appointmentUrl ?? '',
})

const sameEntries = (a: Entries, b: Entries) => STORE_SETTINGS_FIELDS.every((field) => a[field] === b[field])

async function save(values: Entries, revision: number): Promise<StoreSettingsOutcome> {
  try {
    const response = await fetch('/manager/api/store-settings', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, revision }) })
    return storeSettingsOutcome(response.status, await response.json().catch(() => null))
  } catch {
    return { status: 'failed' }
  }
}

/**
 * Store settings, in « Paramètres › Boutique »: the owner edits the store's
 * name in French and Arabic, its WhatsApp number, its enquiry e-mail and its appointment link, then saves explicitly
 * (no autosave). There is no separate « Publier » step: a save is the publication.
 *
 * The form checks the entries with the shared rules before sending; the route checks them again and the database
 * after it. A save presents the revision the page read: if another window saved first, nothing is written (409) and
 * the owner reloads. Nothing is claimed that the route did not confirm. While the store is a demonstration the contacts
 * are stored and shown, never wired: no WhatsApp, e-mail or appointment action. The storefront
 * and the owner's preview read them on their next request.
 */
export function StoreSettingsForm({ initial, identityRows }: { initial: SavedStoreSettings; identityRows?: ReactNode }) {
  const [saved, setSaved] = useState(initial)
  const [entries, setEntries] = useState<Entries>(() => entriesOf(initial))
  const [problems, setProblems] = useState<Partial<Record<StoreSettingsField, StoreSettingsProblem>>>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  const ids = { identity: useId(), contacts: useId() }
  const inputId = (name: StoreSettingsField) => `store-settings-${name}`
  const changed = !sameEntries(entries, entriesOf(saved))

  function edit(field: StoreSettingsField, value: string) {
    setEntries((now) => ({ ...now, [field]: value }))
    setProblems((now) => ({ ...now, [field]: undefined }))
  }

  /** Shows each refused field's problem and moves the focus to the first one. */
  function refuse(found: Partial<Record<StoreSettingsField, StoreSettingsProblem>>) {
    setProblems(found)
    const first = STORE_SETTINGS_FIELDS.find((name) => found[name])
    if (first) document.getElementById(inputId(first))?.focus()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setMessage(null)
    const checked = validateStoreSettingsInput(entries)
    if (!checked.ok) { refuse(checked.problems); return }
    setBusy(true)
    const outcome = await save(entries, saved.revision)
    setBusy(false)
    if (outcome.status === 'saved') {
      setSaved(outcome.settings)
      setEntries(entriesOf(outcome.settings))
      setProblems({})
      setMessage({ status: 'saved', ...SAVED_MESSAGE })
      return
    }
    if (outcome.status === 'invalid') {
      // The route's own refusal: the fields it names, or the form as a whole.
      refuse(outcome.problems)
      setMessage({ status: 'invalid-unnamed', ...refusalMessage('invalid-unnamed') })
      return
    }
    setMessage({ status: outcome.status, ...refusalMessage(outcome.status) })
  }

  function cancel() {
    setEntries(entriesOf(saved))
    setProblems({})
    setMessage(null)
  }

  const field = (name: StoreSettingsField) => ({
    id: inputId(name),
    value: entries[name],
    error: problems[name] ? problemText(name, problems[name]!) : undefined,
    disabled: busy,
    onChange: (event: { target: { value: string } }) => edit(name, event.target.value),
  })

  return (
    // POST to the page, as the account form does: a submit before hydration never puts anything in a URL.
    <form className="v2-settings__store" action="/manager/settings/boutique" method="post" noValidate onSubmit={(event) => void submit(event)}>
      <section className="v2-settings__panel" aria-labelledby={ids.identity}>
        <h2 id={ids.identity}><T>Identité</T></h2>
        <div className="v2-settings__form">
          <TextField {...field('nameFr')} label="Nom de la boutique" language="fr" required maxLength={STORE_NAME_MAX} counter autoComplete="organization"
            help="Affiché sur la vitrine en français et en anglais." />
          <ArabicField {...field('nameAr')} label="Nom de la boutique" maxLength={STORE_NAME_MAX} counter autoComplete="off"
            help="Facultatif. Sans nom arabe, la vitrine en arabe affiche le nom français." />
        </div>
        {identityRows}
      </section>
      <section className="v2-settings__panel" aria-labelledby={ids.contacts}>
        <h2 id={ids.contacts}><T>Coordonnées</T></h2>
        <div className="v2-settings__form">
          <Alert tone="info" live="off" title="Démonstration : aucun contact n’est relié">
            <T>Ces coordonnées sont enregistrées pour la boutique, mais la vitrine reste une démonstration : elles n’ouvrent ni conversation WhatsApp, ni e-mail, ni prise de rendez-vous, et rien n’est envoyé.</T>
          </Alert>
          <TextField {...field('whatsapp')} type="tel" label="WhatsApp" inputMode="tel" autoComplete="off"
            help="Facultatif. Numéro international, par ex. +213 555 12 34 56." />
          <TextField {...field('enquiryEmail')} type="email" label="Adresse de demande" autoComplete="off"
            help="Facultatif. Par ex. contact@exemple.fr." />
          <TextField {...field('appointmentUrl')} type="url" label="Lien de prise de rendez-vous" autoComplete="off"
            help="Facultatif. Lien complet commençant par https://. Il n’est ni ouvert ni vérifié." />
        </div>
      </section>
      <div role="status" aria-live="polite">
        {message && <Alert tone={message.tone} live="off" title={message.title}
          actions={message.status === 'stale' || message.status === 'failed'
            // The page is rendered per request: following the link reads the latest saved values (the form is keyed by revision).
            ? <Link className={buttonClassName('secondary')} href="/manager/settings/boutique" prefetch={false}><T>Recharger la page</T></Link>
            : message.status === 'signed-out' ? <Link className={buttonClassName('secondary')} href="/manager/login" prefetch={false}><T>Se reconnecter</T></Link> : undefined}>
          <T>{message.text}</T>
        </Alert>}
      </div>
      <div className="v2-settings__actions">
        <Button type="submit" variant="primary" loading={busy}><T>Enregistrer</T></Button>
        <Button onClick={cancel} disabled={busy || !changed}><T>Annuler les modifications</T></Button>
      </div>
    </form>
  )
}
