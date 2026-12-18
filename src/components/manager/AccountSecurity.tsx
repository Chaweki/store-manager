'use client'

import { useId, useRef, useState, type FormEvent } from 'react'

import { accountOutcome, accountRefusal, passwordFormErrors, passwordRule, sessionsLabel, type AccountOutcome } from './account-requests'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert, type AlertTone } from './v2/Feedback'
import { TextField } from './v2/Field'
import { T } from './i18n/T'

type Message = { readonly tone: AlertTone; readonly title: string; readonly text: string }
type Errors = { current?: string; next?: string; confirmation?: string }

async function post(path: string, body: object, done: 'changed' | 'signed-out-others'): Promise<AccountOutcome> {
  try {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return accountOutcome(response.status, await response.json().catch(() => null), done)
  } catch {
    return { status: 'failed' }
  }
}

/**
 * Password change, in « Compte et sécurité »: the owner changes the password (the
 * current one, then the new one twice), which signs out every other session, and can sign out the other sessions on
 * their own. The current session stays open. Unlock and deactivation stay with the operator. Nothing is claimed that
 * the route did not confirm; the passwords are cleared after every answer.
 */
export function AccountSecurity({ minLength }: { minLength: number }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState<'password' | 'sessions' | null>(null)
  const [passwordMessage, setPasswordMessage] = useState<Message | null>(null)
  const [sessionsMessage, setSessionsMessage] = useState<Message | null>(null)
  const [confirming, setConfirming] = useState(false)
  const currentRef = useRef<HTMLInputElement>(null)
  const nextRef = useRef<HTMLInputElement>(null)
  const confirmationRef = useRef<HTMLInputElement>(null)
  const ids = { password: useId(), sessions: useId() }

  function clear() {
    setCurrent(''); setNext(''); setConfirmation('')
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setPasswordMessage(null)
    const found = passwordFormErrors(current, next, confirmation, minLength)
    setErrors(found)
    const first = (['current', 'next', 'confirmation'] as const).find((field) => found[field])
    if (first) { ({ current: currentRef, next: nextRef, confirmation: confirmationRef })[first].current?.focus(); return }
    setBusy('password')
    const outcome = await post('/manager/api/auth/password', { currentPassword: current, newPassword: next }, 'changed')
    clear()
    setBusy(null)
    if (outcome.status === 'done') {
      setPasswordMessage({ tone: 'success', title: 'Mot de passe modifié', text: outcome.endedSessions === 0 ? 'Aucune autre session n’était ouverte. Cette session reste ouverte.' : `${sessionsLabel(outcome.endedSessions)} ${outcome.endedSessions === 1 ? 'a été déconnectée' : 'ont été déconnectées'}. Cette session reste ouverte.` })
      return
    }
    setPasswordMessage({ tone: outcome.status === 'failed' ? 'warning' : 'danger', title: outcome.status === 'failed' ? 'Changement non confirmé' : 'Mot de passe non modifié', text: accountRefusal(outcome.status, minLength) })
    currentRef.current?.focus()
  }

  async function signOutOthers() {
    if (busy) return
    setBusy('sessions')
    setSessionsMessage(null)
    const outcome = await post('/manager/api/auth/sign-out-others', {}, 'signed-out-others')
    setBusy(null)
    setConfirming(false)
    if (outcome.status === 'done') {
      setSessionsMessage(outcome.endedSessions === 0
        ? { tone: 'info', title: 'Aucune autre session', text: 'Aucune autre session n’était ouverte. Cette session reste ouverte.' }
        : { tone: 'success', title: 'Autres sessions déconnectées', text: `${sessionsLabel(outcome.endedSessions)} ${outcome.endedSessions === 1 ? 'a été déconnectée' : 'ont été déconnectées'}. Cette session reste ouverte.` })
      return
    }
    setSessionsMessage(outcome.status === 'failed'
      ? { tone: 'warning', title: 'Déconnexion non confirmée', text: 'Rechargez la page avant de réessayer.' }
      : { tone: 'danger', title: 'Rien n’a été déconnecté', text: accountRefusal(outcome.status, minLength) })
  }

  return <>
    <section className="v2-settings__panel" aria-labelledby={ids.password}>
      <h2 id={ids.password}><T>Changer le mot de passe</T></h2>
      {/* POST to the page, as the login form does: a submit before hydration never puts anything in a URL. */}
      <form className="v2-settings__form" action="/manager/settings/compte" method="post" noValidate onSubmit={(event) => void changePassword(event)}>
        <p><T>Le changement déconnecte toutes vos autres sessions ; celle-ci reste ouverte. Un essai avec un mot de passe actuel incorrect compte comme une tentative de connexion.</T></p>
        <TextField ref={currentRef} id="account-current-password" label="Mot de passe actuel" type="password" autoComplete="current-password" required value={current} error={errors.current}
          onChange={(event) => { setCurrent(event.target.value); setErrors((now) => ({ ...now, current: undefined })) }} />
        <TextField ref={nextRef} id="account-new-password" label="Nouveau mot de passe" type="password" autoComplete="new-password" required value={next} error={errors.next} help={passwordRule(minLength)}
          onChange={(event) => { setNext(event.target.value); setErrors((now) => ({ ...now, next: undefined })) }} />
        <TextField ref={confirmationRef} id="account-new-password-confirmation" label="Confirmer le nouveau mot de passe" type="password" autoComplete="new-password" required value={confirmation} error={errors.confirmation}
          onChange={(event) => { setConfirmation(event.target.value); setErrors((now) => ({ ...now, confirmation: undefined })) }} />
        <div role="status" aria-live="polite">{passwordMessage && <Alert tone={passwordMessage.tone} live="off" title={passwordMessage.title}><T>{passwordMessage.text}</T></Alert>}</div>
        <div><Button type="submit" variant="primary" loading={busy === 'password'} disabled={busy === 'sessions'}><T>Changer le mot de passe</T></Button></div>
      </form>
    </section>
    <section className="v2-settings__panel" aria-labelledby={ids.sessions}>
      <h2 id={ids.sessions}><T>Sessions</T></h2>
      <div className="v2-settings__form">
        <p><T>Déconnecte les autres navigateurs et appareils connectés à ce compte. Cette session reste ouverte.</T></p>
        <div role="status" aria-live="polite">{sessionsMessage && <Alert tone={sessionsMessage.tone} live="off" title={sessionsMessage.title}><T>{sessionsMessage.text}</T></Alert>}</div>
        <div><Button onClick={() => { setSessionsMessage(null); setConfirming(true) }} disabled={busy !== null}><T>Déconnecter les autres sessions…</T></Button></div>
        <p><T>Déverrouillage et désactivation du compte : par l’opérateur de l’installation, pas depuis le Manager.</T></p>
      </div>
    </section>
    <Dialog
      open={confirming}
      role="alertdialog"
      dismissible={busy !== 'sessions'}
      onClose={() => { if (busy !== 'sessions') setConfirming(false) }}
      title="Déconnecter les autres sessions ?"
      description="Les autres navigateurs et appareils connectés à ce compte devront se reconnecter. Cette session reste ouverte."
      actions={<><Button onClick={() => setConfirming(false)} disabled={busy === 'sessions'}><T>Annuler</T></Button><Button variant="primary" loading={busy === 'sessions'} onClick={() => void signOutOthers()}><T>Déconnecter les autres sessions</T></Button></>}
    />
  </>
}
