// The owner-account routes' answers, as the « Compte et sécurité » forms read them (src/cms/native-auth.ts:
// changePasswordResponse, signOutOthersResponse). An answer that is not one of these is 'failed': the screen never
// claims a change it cannot confirm. The minimum length comes from the server's policy through the settings page
// (src/server/auth/policy.ts, MIN_PASSWORD_LENGTH): no server module here.

export type AccountOutcome =
  | { readonly status: 'done'; readonly endedSessions: number }
  | { readonly status: 'signed-out' }
  | { readonly status: 'wrong-password' }
  | { readonly status: 'weak' }
  | { readonly status: 'unchanged' }
  | { readonly status: 'not-installed' }
  | { readonly status: 'failed' }

function errorOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
}

export function accountOutcome(status: number, body: unknown, done: 'changed' | 'signed-out-others'): AccountOutcome {
  if (status === 200 && typeof body === 'object' && body !== null) {
    const { changed, endedSessions } = body as { changed?: unknown; endedSessions?: unknown }
    const counted = typeof endedSessions === 'number' && Number.isSafeInteger(endedSessions) && endedSessions >= 0
    if (counted && (done === 'signed-out-others' || changed === true)) return { status: 'done', endedSessions: endedSessions as number }
    return { status: 'failed' }
  }
  const error = errorOf(body)
  if (status === 401 && error === 'Sign in as the owner') return { status: 'signed-out' }
  if (status === 403 && error === 'Invalid credentials') return { status: 'wrong-password' }
  if (status === 400 && error === 'New password too weak') return { status: 'weak' }
  if (status === 400 && error === 'New password unchanged') return { status: 'unchanged' }
  if (status === 503 && error === 'Account management is not installed on this database') return { status: 'not-installed' }
  return { status: 'failed' }
}

export function passwordRule(minLength: number): string {
  return `Au moins ${minLength} caractères (les espaces au début et à la fin ne comptent pas).`
}

/** The form's own checks, before anything is sent; the route checks the same rules again. */
export function passwordFormErrors(current: string, next: string, confirmation: string, minLength: number): { current?: string; next?: string; confirmation?: string } {
  const errors: { current?: string; next?: string; confirmation?: string } = {}
  if (current.trim() === '') errors.current = 'Saisissez votre mot de passe actuel.'
  if (next.trim().length < minLength) errors.next = `Le nouveau mot de passe doit compter au moins ${minLength} caractères.`
  else if (next === current) errors.next = 'Le nouveau mot de passe doit être différent de l’actuel.'
  if (!errors.next && confirmation !== next) errors.confirmation = 'La confirmation ne correspond pas au nouveau mot de passe.'
  return errors
}

/** "1 autre session", "3 autres sessions". */
export function sessionsLabel(count: number): string {
  return count === 1 ? `${count} autre session` : `${count} autres sessions`
}

const accountRefusals: Record<Exclude<AccountOutcome['status'], 'done' | 'weak'>, string> = {
  'signed-out': 'Votre session a expiré ou a été fermée : reconnectez-vous. Rien n’a été modifié.',
  'wrong-password': 'Mot de passe actuel incorrect, ou compte verrouillé après plusieurs essais (15 minutes). Rien n’a été modifié.',
  unchanged: 'Le nouveau mot de passe est identique à l’actuel. Rien n’a été modifié.',
  'not-installed': 'Cette installation n’a pas encore la gestion du compte : l’opérateur doit appliquer la mise à niveau de la base (npm run dev:setup en développement). Rien n’a été modifié.',
  failed: 'Résultat non confirmé : rechargez la page avant de réessayer. Si votre ancien mot de passe est refusé à la prochaine connexion, utilisez le nouveau.',
}

export function accountRefusal(status: Exclude<AccountOutcome['status'], 'done'>, minLength: number): string {
  // The rule of passwordRule, written out as one sentence so that it has its Arabic.
  return status === 'weak' ? `Nouveau mot de passe refusé : au moins ${minLength} caractères (les espaces au début et à la fin ne comptent pas). Rien n’a été modifié.` : accountRefusals[status]
}
