'use client'

import { useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from './v2/Button'
import { Checkbox } from './v2/Choice'
import { Alert, SaveStatus } from './v2/Feedback'
import { TextField } from './v2/Field'
import { T } from './i18n/T'

type FieldErrors = { email?: string; password?: string }

// Every 401/403 shows "Connexion refusée": it is
// true for wrong credentials, a locked account and a refused origin alike. The body
// is the design's, and its lockout sentence matches the native policy (src/server/auth/policy.ts: 5 attempts, 15 minutes).
// The service and network bodies replace the design's body for those failures.
type LoginError = { tone: 'danger' | 'warning'; title: string; body: string }

const credentialsError: LoginError = { tone: 'danger', title: 'Connexion refusée', body: 'Vérifiez vos identifiants. Après 5 essais, le compte est verrouillé 15 minutes.' }
const serviceError: LoginError = { tone: 'warning', title: 'Connexion impossible pour le moment', body: 'Le service de connexion ne répond pas correctement. Réessayez dans un instant.' }
const networkError: LoginError = { tone: 'warning', title: 'Connexion impossible pour le moment', body: 'La connexion réseau a échoué. Vérifiez votre accès à Internet et réessayez.' }

const subscribeToNothing = () => () => undefined
const whenHydrated = () => true
const beforeHydration = () => false

export function LoginForm() {
  const router = useRouter()
  // False in the server's HTML and while React hydrates: without the handler, a submit would be native.
  const ready = useSyncExternalStore(subscribeToNothing, whenHydrated, beforeHydration)
  const [error, setError] = useState<LoginError | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [busy, setBusy] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const busyRef = useRef(false)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busyRef.current) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim()
    const password = String(form.get('password') ?? '')
    const errors: FieldErrors = {}
    if (!email) errors.email = 'Saisissez votre adresse e-mail.'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Saisissez une adresse e-mail valide.'
    if (!password) errors.password = 'Saisissez votre mot de passe.'
    setFieldErrors(errors)
    setError(null)
    if (errors.email || errors.password) {
      if (errors.email) emailRef.current?.focus()
      else passwordRef.current?.focus()
      return
    }
    busyRef.current = true
    setBusy(true)
    let navigating = false
    try {
      // The native sign-in route; one 401 for every refused sign-in.
      const response = await fetch('/manager/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ email, password }),
      })
      if (response.status === 401 || response.status === 403) {
        setError(credentialsError)
        return
      }
      if (!response.ok) {
        setError(serviceError)
        return
      }
      navigating = true
      router.replace('/manager')
      router.refresh()
    } catch {
      setError(networkError)
    } finally {
      if (!navigating) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }

  // Credentials must never reach a URL. The disabled default button also stops Enter, so
  // nothing submits before the handler exists, and the uncontrolled fields keep what is typed.
  // method="post" is the second layer: even a scripted native submit stays out of the URL.
  return <form onSubmit={login} action="/manager/login" method="post" className="v2-login__form" noValidate aria-busy={busy}>
    {error && <Alert tone={error.tone} title={error.title} live="assertive" icon={error.tone === 'warning' ? 'wifi-slash' : undefined}><T>{error.body}</T></Alert>}
    <div className="v2-login__fields">
      <TextField ref={emailRef} label="Adresse e-mail" name="email" type="email" autoComplete="username" required error={fieldErrors.email} onChange={() => setFieldErrors((current) => ({ ...current, email: undefined }))} />
      <TextField ltr ref={passwordRef} id="login-password" label="Mot de passe" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required error={fieldErrors.password} onChange={() => setFieldErrors((current) => ({ ...current, password: undefined }))} />
      <Checkbox label="Afficher le mot de passe" checked={showPassword} onChange={(event) => setShowPassword(event.currentTarget.checked)} />
    </div>
    <noscript><p className="v2-login__unavailable"><T>La connexion a besoin de JavaScript : activez-le, puis rechargez la page.</T></p></noscript>
    {!ready && <SaveStatus state="saving" className="v2-login__preparing" label="Préparation de la connexion… Si ce message reste affiché, rechargez la page." />}
    <Button variant="primary" type="submit" disabled={!ready} loading={busy} className="v2-login__submit">{busy ? <T m={"Connexion…"} /> : <T m={"Se connecter"} />}</Button>
  </form>
}
