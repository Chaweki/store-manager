'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { requestSignOut } from './useUnsavedChangesGuard'
import { Icon } from './v2/Icon'
import { T } from './i18n/T'

const logoutFailed = 'Déconnexion impossible. Réessayez.'

// The sidebar, drawer, Plus sheet and account menu each render a sign-out
// control; while one request runs, every other control waits for it.
let pendingLogout: Promise<boolean> | null = null

function requestLogout() {
  pendingLogout ??= fetch('/manager/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
    .then((response) => response.ok, () => false)
    .finally(() => { pendingLogout = null })
  return pendingLogout
}

/** The native sign-out route (a 503 keeps the session and shows the error), then the login page; shared by every sign-out control of the shell. */
export function useLogout() {
  const router = useRouter()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function signOut() {
    setBusy(true); setError('')
    if (await requestLogout()) {
      router.replace('/manager/login')
      router.refresh()
    } else {
      setError(logoutFailed)
      setBusy(false)
    }
  }
  // An editor with unsaved work asks first; the sign-out itself is unchanged.
  return { logout: () => requestSignOut(() => void signOut()), busy, error }
}

/** The V2 navigation item "Se déconnecter" (sign-out icon), for the sidebar, the drawer and the Plus sheet. */
export function LogoutButton() {
  const { logout, busy, error } = useLogout()
  return <>
    {/* aria-disabled rather than disabled keeps focus on the button while the request runs. */}
    <button type="button" className="v2-nav-item" onClick={busy ? undefined : logout} aria-disabled={busy || undefined}>
      <Icon name="sign-out" size={18} />
      <span className="v2-nav-item__label"><T>Se déconnecter</T></span>
    </button>
    {error && <p role="alert" className="v2-shell__error"><T>{error}</T></p>}
  </>
}
