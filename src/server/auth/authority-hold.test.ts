// The owner and session hold of the Manager's in-process writes (src/server/auth/authority-hold.ts), on a
// scripted transaction. The locks themselves, and the definer 040 installs, are exercised in tests/integration.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL, AUTHORITY_OWNER_SQL, AUTHORITY_RATE_WINDOW_SECONDS, AUTHORITY_SESSION_SQL, AuthorityFenced, AuthorityRateLimited, AuthorityRefused, V3_AUTHORITY_HOLD_SQL, authenticatedSessionId,
  holdOwnerSession, isAuthorityFenced, isAuthorityRateLimited, isAuthorityRefused, ownerSessionHold,
} from './authority-hold'

const SESSION = '0f6a1c2e-3b4d-4e5f-9a0b-1c2d3e4f5a6b'

type Answer = { rows?: unknown[] } | Error

/** A transaction that answers each statement with the next of `answers` (an Error is thrown), recording what was sent. */
function scripted(...answers: Answer[]) {
  const sent: { text: string; values?: unknown[] }[] = []
  const tx = {
    async query(text: string, values?: unknown[]) {
      sent.push({ text, values })
      const answer = answers.shift()
      if (answer === undefined) throw new Error('unexpected statement')
      if (answer instanceof Error) throw answer
      return { rows: answer.rows ?? [] }
    },
  }
  return { tx, sent }
}

const sqlError = (code: string) => Object.assign(new Error('private detail'), { code })
/** The detection's answer: V2's hold (`installed`), and V3's, absent unless given. */
const installed = (value: unknown, v3: unknown = false): Answer => ({ rows: [{ installed: value, v3 }] })

describe('holdOwnerSession', () => {
  it('locks the fence, the owner and the session through the reviewed definer where it is installed: one call with the owner, the session and the generation', async () => {
    const db = scripted(installed(true), { rows: [{ held: true }] })
    await expect(holdOwnerSession(db.tx, 7, SESSION, 3)).resolves.toBeUndefined()
    expect(db.sent).toEqual([{ text: AUTHORITY_HOLD_INSTALLED_SQL }, { text: AUTHORITY_HOLD_SQL, values: [7, SESSION, 3] }])
  })

  it('where the definer is installed, writes nothing without a trusted generation, and answers its DC008 as fenced', async () => {
    for (const generation of [undefined, null, 0, -1, 1.5, Number.NaN, 1e15, 2 ** 53]) {
      const db = scripted(installed(true))
      const error = await holdOwnerSession(db.tx, 7, SESSION, generation).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AuthorityFenced)
      expect(isAuthorityFenced(error)).toBe(true)
      expect(isAuthorityRefused(error)).toBe(false)
      expect(error).toMatchObject({ code: 'DC008', message: 'Owner session fenced' })
      expect(db.sent).toEqual([{ text: AUTHORITY_HOLD_INSTALLED_SQL }])
    }
    const fenced = await holdOwnerSession(scripted(installed(true), sqlError('DC008')).tx, 7, SESSION, 3).catch((caught: unknown) => caught)
    expect(fenced).toBeInstanceOf(AuthorityFenced)
    // Without the definer there is no fence to hold: the generation is not needed.
    await expect(holdOwnerSession(scripted(installed(false), { rows: [{ held: 1 }] }, { rows: [{ held: 1 }] }).tx, 7, SESSION)).resolves.toBeUndefined()
  })

  it('refuses the definer\'s DC002 and DC001 and any answer but held = true; passes other failures through', async () => {
    for (const answer of [sqlError('DC002'), sqlError('DC001'), { rows: [{ held: false }] }, { rows: [{ held: 1 }] }, { rows: [{ held: null }] }, { rows: [] }]) {
      const error = await holdOwnerSession(scripted(installed(true), answer).tx, 7, SESSION, 3).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AuthorityRefused)
      expect(isAuthorityRefused(error)).toBe(true)
      expect(error).toMatchObject({ code: 'DC002', message: 'Owner session refused' })
    }
    const busy = sqlError('55P03')
    await expect(holdOwnerSession(scripted(installed(true), busy).tx, 7, SESSION, 3)).rejects.toBe(busy)
    expect(isAuthorityRefused(busy)).toBe(false)
  })

  it('locks them directly where it is not: the owner, then the session, the session once more after a skipped row', async () => {
    const direct = scripted(installed(false), { rows: [{ held: 1 }] }, { rows: [{ held: 1 }] })
    await holdOwnerSession(direct.tx, 7, SESSION)
    expect(direct.sent).toEqual([{ text: AUTHORITY_HOLD_INSTALLED_SQL }, { text: AUTHORITY_OWNER_SQL, values: [7] }, { text: AUTHORITY_SESSION_SQL, values: [7, SESSION] }])
    const retried = scripted(installed(false), { rows: [{ held: 1 }] }, { rows: [] }, { rows: [{ held: 1 }] })
    await holdOwnerSession(retried.tx, 7, SESSION)
    expect(retried.sent.map((statement) => statement.text)).toEqual([AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_OWNER_SQL, AUTHORITY_SESSION_SQL, AUTHORITY_SESSION_SQL])
    // No owner row, or no session row twice: refused.
    for (const answers of [[{ rows: [] }], [{ rows: [{ held: 1 }] }, { rows: [] }, { rows: [] }]]) {
      await expect(holdOwnerSession(scripted(installed(false), ...answers).tx, 7, SESSION)).rejects.toBeInstanceOf(AuthorityRefused)
    }
  })

  it('fails closed on an unreadable detection, as a failure rather than a refusal', async () => {
    for (const answer of [installed('yes'), installed(null), { rows: [] }]) {
      const error = await holdOwnerSession(scripted(answer).tx, 7, SESSION).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(Error)
      expect(isAuthorityRefused(error)).toBe(false)
    }
  })

  it('where the V3 profile is installed, one call of its runtime hold with the owner and the session, no generation', async () => {
    for (const generation of [undefined, null, 3]) {
      const db = scripted(installed(false, true), { rows: [{ held: true }] })
      await expect(holdOwnerSession(db.tx, 7, SESSION, generation)).resolves.toBeUndefined()
      expect(db.sent).toEqual([{ text: AUTHORITY_HOLD_INSTALLED_SQL }, { text: V3_AUTHORITY_HOLD_SQL, values: [7, SESSION] }])
    }
  })

  it('answers the V3 hold\'s DG001 and DG002 and any answer but held = true as refused, DG007 as fenced, DG008 as rate limited (a kind of fenced); passes other failures through', async () => {
    for (const answer of [sqlError('DG002'), sqlError('DG001'), { rows: [{ held: false }] }, { rows: [{ held: 1 }] }, { rows: [{ held: null }] }, { rows: [] }]) {
      const error = await holdOwnerSession(scripted(installed(false, true), answer).tx, 7, SESSION).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AuthorityRefused)
    }
    const gate = await holdOwnerSession(scripted(installed(false, true), sqlError('DG007')).tx, 7, SESSION).catch((caught: unknown) => caught)
    expect(gate).toBeInstanceOf(AuthorityFenced)
    expect(isAuthorityRateLimited(gate)).toBe(false)
    expect(gate).toMatchObject({ code: 'DG007', message: 'Owner session fenced' })
    const limited = await holdOwnerSession(scripted(installed(false, true), sqlError('DG008')).tx, 7, SESSION).catch((caught: unknown) => caught)
    expect(limited).toBeInstanceOf(AuthorityRateLimited)
    expect(isAuthorityFenced(limited)).toBe(true)
    expect(isAuthorityRefused(limited)).toBe(false)
    expect(limited).toMatchObject({ code: 'DG008', message: 'Owner session rate limited' })
    // V2's runtime codes mean nothing to the V3 hold: passed through, never read as a refusal.
    for (const code of ['55P03', 'DC002', 'DC008', '42501']) {
      const failure = sqlError(code)
      await expect(holdOwnerSession(scripted(installed(false, true), failure).tx, 7, SESSION)).rejects.toBe(failure)
    }
  })

  it('AUTHORITY_RATE_WINDOW_SECONDS is the V3 hold\'s own window, in its source: both limits count the holds of the last 60 seconds', () => {
    const source = readFileSync(path.join(process.cwd(), 'database/v3/profile/01-session-authority.sql'), 'utf8')
    const limit = /IF \(SELECT pg_catalog\.count\(\*\) FROM public\.djs_v3_holds h WHERE h\.session_id = p_session AND h\.taken_at > v_now - interval '(\d+) seconds'\) >= 60\s+OR \(SELECT pg_catalog\.count\(\*\) FROM public\.djs_v3_holds h WHERE h\.owner_id = p_owner AND h\.taken_at > v_now - interval '(\d+) seconds'\) >= 300 THEN\s+PERFORM public\.djs_grant_refuse\('DG008'/.exec(source)
    expect(limit, 'the DG008 condition of the V3 hold').not.toBeNull()
    expect([Number(limit![1]), Number(limit![2])]).toEqual([AUTHORITY_RATE_WINDOW_SECONDS, AUTHORITY_RATE_WINDOW_SECONDS])
    expect(AUTHORITY_RATE_WINDOW_SECONDS).toBe(60)
  })

  it('refuses a malformed detection (each value a boolean, never both true, exactly one row) before any hold or fallback statement', async () => {
    const malformed: Answer[] = [
      // `installed` missing or not a boolean, whatever `v3` says (a malformed `installed` once reached the V3 path).
      { rows: [{ v3: true }] }, { rows: [{ v3: false }] },
      { rows: [{ installed: 'true', v3: true }] }, { rows: [{ installed: 1, v3: true }] }, { rows: [{ installed: null, v3: true }] },
      { rows: [{ installed: 'false', v3: false }] }, { rows: [{ installed: 0, v3: false }] },
      // `v3` missing or not a boolean, whatever `installed` says.
      { rows: [{ installed: true }] }, { rows: [{ installed: false }] },
      { rows: [{ installed: true, v3: 'false' }] }, { rows: [{ installed: false, v3: 1 }] }, { rows: [{ installed: false, v3: null }] },
      // Both authorities present.
      { rows: [{ installed: true, v3: true }] },
      // Not exactly one row of values.
      { rows: [] }, { rows: [{ installed: false, v3: true }, { installed: false, v3: true }] }, { rows: [null] }, { rows: ['installed'] },
    ]
    for (const answer of malformed) {
      const db = scripted(answer)
      const error = await holdOwnerSession(db.tx, 7, SESSION, 3).catch((caught: unknown) => caught)
      expect(error, JSON.stringify(answer)).toBeInstanceOf(Error)
      expect(error).toMatchObject({ message: 'Owner session state unreadable' })
      expect(isAuthorityRefused(error)).toBe(false)
      expect(isAuthorityFenced(error)).toBe(false)
      // Nothing after the detection: no V2 or V3 hold, no direct lock.
      expect(db.sent).toEqual([{ text: AUTHORITY_HOLD_INSTALLED_SQL }])
    }
  })

  it('keeps the three valid paths: V2 hold, V3 hold, direct locks', async () => {
    const v2 = scripted(installed(true, false), { rows: [{ held: true }] })
    await holdOwnerSession(v2.tx, 7, SESSION, 3)
    expect(v2.sent.map((statement) => statement.text)).toEqual([AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_HOLD_SQL])
    const v3 = scripted(installed(false, true), { rows: [{ held: true }] })
    await holdOwnerSession(v3.tx, 7, SESSION, 3)
    expect(v3.sent.map((statement) => statement.text)).toEqual([AUTHORITY_HOLD_INSTALLED_SQL, V3_AUTHORITY_HOLD_SQL])
    const direct = scripted(installed(false, false), { rows: [{ held: 1 }] }, { rows: [{ held: 1 }] })
    await holdOwnerSession(direct.tx, 7, SESSION, 3)
    expect(direct.sent.map((statement) => statement.text)).toEqual([AUTHORITY_HOLD_INSTALLED_SQL, AUTHORITY_OWNER_SQL, AUTHORITY_SESSION_SQL])
  })

  it('refuses an owner id or a session id it cannot use, before any statement', async () => {
    for (const [ownerId, sessionId] of [[0, SESSION], [-1, SESSION], [1.5, SESSION], [2 ** 31, SESSION], [Number.NaN, SESSION], [7, undefined], [7, 42], [7, 'not-a-session'], [7, SESSION.toUpperCase()]] as const) {
      const db = scripted()
      await expect(holdOwnerSession(db.tx, ownerId, sessionId)).rejects.toBeInstanceOf(AuthorityRefused)
      expect(db.sent).toEqual([])
    }
  })
})

describe('ownerSessionHold', () => {
  it('holds the user\'s id and its `_sid`, read as an own data property only', async () => {
    const user = { id: 7, _sid: SESSION }
    const held = scripted(installed(true), { rows: [{ held: true }] })
    await ownerSessionHold(user, 3)(held.tx)
    expect(held.sent[1]).toEqual({ text: AUTHORITY_HOLD_SQL, values: [7, SESSION, 3] })
    const inherited = Object.assign(Object.create({ _sid: SESSION }) as object, { id: 7 })
    const getter = Object.defineProperty({ id: 7 }, '_sid', { get: () => SESSION, enumerable: true })
    for (const refused of [inherited, getter, { id: '7', _sid: SESSION }, { id: 7 }, { id: 7, _sid: 42 }, {}]) {
      const db = scripted()
      await expect(ownerSessionHold(refused, 3)(db.tx)).rejects.toBeInstanceOf(AuthorityRefused)
      expect(db.sent).toEqual([])
    }
    expect(authenticatedSessionId(user)).toBe(SESSION)
    for (const value of [inherited, getter, null, 'user']) expect(authenticatedSessionId(value)).toBeUndefined()
  })
})
