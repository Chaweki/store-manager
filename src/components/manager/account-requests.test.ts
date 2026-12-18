import { describe, expect, it } from 'vitest'

import { accountOutcome, accountRefusal, passwordFormErrors, passwordRule, sessionsLabel } from './account-requests'

// The « Compte et sécurité » forms read only the routes' fixed answers (src/cms/native-auth.ts).

describe('owner-account answers', () => {
  it('reads a confirmed change and a confirmed sign-out of other sessions', () => {
    expect(accountOutcome(200, { changed: true, endedSessions: 2 }, 'changed')).toEqual({ status: 'done', endedSessions: 2 })
    expect(accountOutcome(200, { endedSessions: 0 }, 'signed-out-others')).toEqual({ status: 'done', endedSessions: 0 })
    // Anything short of a confirmation is never reported as done.
    for (const body of [{ endedSessions: 2 }, { changed: true }, { changed: true, endedSessions: -1 }, { changed: 'yes', endedSessions: 1 }, null, 'ok']) {
      expect(accountOutcome(200, body, 'changed'), JSON.stringify(body)).toEqual({ status: 'failed' })
    }
    expect(accountOutcome(200, { endedSessions: 1.5 }, 'signed-out-others')).toEqual({ status: 'failed' })
  })

  it('reads each refusal by its exact status and text, and anything else as failed', () => {
    expect(accountOutcome(401, { error: 'Sign in as the owner' }, 'changed')).toEqual({ status: 'signed-out' })
    expect(accountOutcome(403, { error: 'Invalid credentials' }, 'changed')).toEqual({ status: 'wrong-password' })
    expect(accountOutcome(400, { error: 'New password too weak' }, 'changed')).toEqual({ status: 'weak' })
    expect(accountOutcome(400, { error: 'New password unchanged' }, 'changed')).toEqual({ status: 'unchanged' })
    expect(accountOutcome(503, { error: 'Account management is not installed on this database' }, 'signed-out-others')).toEqual({ status: 'not-installed' })
    for (const [status, body] of [[403, { error: 'Invalid origin' }], [400, { error: 'Invalid request' }], [503, { error: 'Sign-in is temporarily unavailable. Please try again.' }], [500, null], [401, { error: 'Invalid credentials' }]] as const) {
      expect(accountOutcome(status, body, 'changed'), `${status}`).toEqual({ status: 'failed' })
    }
  })

  it('checks the form before sending, with the server\'s rule', () => {
    expect(passwordFormErrors('', 'x'.repeat(16), 'x'.repeat(16), 16)).toEqual({ current: 'Saisissez votre mot de passe actuel.' })
    expect(passwordFormErrors('old', `  ${'x'.repeat(15)}  `, '', 16)).toEqual({ next: 'Le nouveau mot de passe doit compter au moins 16 caractères.' })
    expect(passwordFormErrors('x'.repeat(16), 'x'.repeat(16), 'x'.repeat(16), 16)).toEqual({ next: 'Le nouveau mot de passe doit être différent de l’actuel.' })
    expect(passwordFormErrors('old', 'x'.repeat(16), 'y'.repeat(16), 16)).toEqual({ confirmation: 'La confirmation ne correspond pas au nouveau mot de passe.' })
    expect(passwordFormErrors('old', 'x'.repeat(16), 'x'.repeat(16), 16)).toEqual({})
    expect(passwordRule(16)).toBe('Au moins 16 caractères (les espaces au début et à la fin ne comptent pas).')
  })

  it('says what happened in French, and that nothing changed on a refusal', () => {
    expect([0, 1, 3].map(sessionsLabel)).toEqual(['0 autres sessions', '1 autre session', '3 autres sessions'])
    for (const status of ['signed-out', 'wrong-password', 'weak', 'unchanged', 'not-installed'] as const) expect(accountRefusal(status, 16), status).toContain('Rien n’a été modifié.')
    expect(accountRefusal('weak', 16)).toContain('au moins 16 caractères')
    // The refusal writes the rule out (for its Arabic); it must stay the same rule as passwordRule.
    for (const length of [12, 16]) expect(accountRefusal('weak', length)).toBe(`Nouveau mot de passe refusé : ${passwordRule(length).toLowerCase()} Rien n’a été modifié.`)
    expect(accountRefusal('failed', 16)).toContain('Résultat non confirmé')
  })
})
