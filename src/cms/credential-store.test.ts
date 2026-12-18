// The process-local credential store
// (src/cms/credential-store.ts): file-loaded credentials are kept in memory and read through runtimeSettings() and
// credentialValue(); process.env is never written, so no child process inherits them and nothing that prints the
// environment shows them.
import { spawnSync } from 'node:child_process'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CredentialStoreRefusal, credentialHolder, credentialValue, forgetCredentials, releaseCredentials, runtimeSettings, storeCredentials, storedCredentialNames,
} from './credential-store'

const TOKEN = 'c3'.repeat(32)
const KEY = 'k'.repeat(48)

beforeEach(() => forgetCredentials())
afterEach(() => {
  forgetCredentials()
  vi.unstubAllEnvs()
})

describe('the process-local credential store', () => {
  it('holds the credentials of one process role, once', () => {
    expect(credentialHolder()).toBeNull()
    storeCredentials('issuer', new Map([['DJS_ISSUER_SERVICE_TOKEN', TOKEN], ['DJS_PAYLOAD_SECRET', KEY]]))
    expect(credentialHolder()).toBe('issuer')
    expect(storedCredentialNames()).toEqual(['DJS_ISSUER_SERVICE_TOKEN', 'DJS_PAYLOAD_SECRET'])
    // The same role again changes nothing; another role is refused.
    storeCredentials('issuer', new Map([['DJS_PAYLOAD_SECRET', 'other']]))
    expect(credentialValue('DJS_PAYLOAD_SECRET')).toBe(KEY)
    expect(() => storeCredentials('writer', new Map())).toThrow(CredentialStoreRefusal)
  })

  it('keeps its own copy: changing the map it was given changes nothing', () => {
    const values = new Map([['DJS_PAYLOAD_SECRET', KEY]])
    storeCredentials('issuer', values)
    values.set('DJS_PAYLOAD_SECRET', 'changed')
    expect(credentialValue('DJS_PAYLOAD_SECRET')).toBe(KEY)
  })

  it('never writes process.env, and runtimeSettings answers a new object each time', () => {
    const before = { ...process.env }
    storeCredentials('writer', new Map([['DJS_WRITER_SERVICE_TOKEN', TOKEN]]))
    const settings = runtimeSettings()
    expect(settings.DJS_WRITER_SERVICE_TOKEN).toBe(TOKEN)
    expect(process.env.DJS_WRITER_SERVICE_TOKEN).toBeUndefined()
    expect(settings).not.toBe(process.env)
    expect(runtimeSettings()).not.toBe(settings)
    settings.DJS_WRITER_SERVICE_TOKEN = 'mutated'
    expect(credentialValue('DJS_WRITER_SERVICE_TOKEN')).toBe(TOKEN)
    expect({ ...process.env }).toEqual(before)
  })

  it('puts the stored credentials over the given environment, without changing it', () => {
    const env = { DJS_DATABASE_MODE: 'hosted', DJS_WRITER_SERVICE_TOKEN_FILE: '/run/credentials/writer/token' }
    storeCredentials('writer', new Map([['DJS_WRITER_SERVICE_TOKEN', TOKEN]]))
    expect(runtimeSettings(env)).toEqual({ ...env, DJS_WRITER_SERVICE_TOKEN: TOKEN })
    expect(env).toEqual({ DJS_DATABASE_MODE: 'hosted', DJS_WRITER_SERVICE_TOKEN_FILE: '/run/credentials/writer/token' })
  })

  it('without stored credentials, local and test modes read their variables as before', () => {
    vi.stubEnv('DJS_WRITER_SERVICE_TOKEN', TOKEN)
    expect(credentialValue('DJS_WRITER_SERVICE_TOKEN')).toBe(TOKEN)
    expect(runtimeSettings().DJS_WRITER_SERVICE_TOKEN).toBe(TOKEN)
    expect(credentialValue('DJS_PAYLOAD_SECRET', {})).toBeUndefined()
  })

  it('a child process started after loading does not inherit a stored credential', () => {
    storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY]]))
    const child = spawnSync(process.execPath, ['-e', "process.stdout.write(process.env.DJS_PAYLOAD_SECRET === undefined ? 'absent' : 'present')"], { encoding: 'utf8', env: process.env })
    expect(child.status).toBe(0)
    expect(child.stdout).toBe('absent')
  })

  it('names credentials only, never their values, in what it reports', () => {
    storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY]]))
    let message = ''
    try { storeCredentials('writer', new Map([['DJS_WRITER_SERVICE_TOKEN', TOKEN]])) } catch (error) { message = (error as Error).message }
    expect(`${message}${JSON.stringify(storedCredentialNames())}${credentialHolder()}`).not.toMatch(new RegExp(`${KEY}|${TOKEN}`))
  })

  it('forgets everything on request', () => {
    storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY]]))
    forgetCredentials()
    expect(credentialHolder()).toBeNull()
    expect(credentialValue('DJS_PAYLOAD_SECRET', {})).toBeUndefined()
  })
})

// A start-up that fails after loading releases what it stored, and only that (src/cms/manager-startup.ts
// prepareManagerStartup).
describe('releasing what one call stored (the lease)', () => {
  it('answers a lease to the call that fills the store, and none to a later call for the same holder', () => {
    const lease = storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY]]))
    expect(lease).not.toBeNull()
    expect(storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', 'other']]))).toBeNull()
    // The lease holds no value.
    expect(JSON.stringify(lease)).not.toContain(KEY)
  })

  it('releases the stored credentials with that lease, once', () => {
    const lease = storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY], ['DJS_WRITER_SERVICE_TOKEN', TOKEN]]))!
    expect(releaseCredentials(lease)).toBe(true)
    expect(credentialHolder()).toBeNull()
    expect(storedCredentialNames()).toEqual([])
    expect(credentialValue('DJS_PAYLOAD_SECRET', {})).toBeUndefined()
    expect(runtimeSettings({}).DJS_WRITER_SERVICE_TOKEN).toBeUndefined()
    expect(releaseCredentials(lease)).toBe(false)
  })

  it('never releases what another call stored: a stale lease changes nothing', () => {
    const stale = storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', 'first']]))!
    forgetCredentials()
    storeCredentials('writer', new Map([['DJS_WRITER_SERVICE_TOKEN', TOKEN]]))
    expect(releaseCredentials(stale)).toBe(false)
    expect(credentialHolder()).toBe('writer')
    expect(credentialValue('DJS_WRITER_SERVICE_TOKEN', {})).toBe(TOKEN)
    // Nor a lease of the same holder's earlier store.
    forgetCredentials()
    const current = storeCredentials('manager', new Map([['DJS_PAYLOAD_SECRET', KEY]]))!
    expect(releaseCredentials(stale)).toBe(false)
    expect(credentialValue('DJS_PAYLOAD_SECRET', {})).toBe(KEY)
    expect(releaseCredentials(current)).toBe(true)
  })

  it('leaves process.env and settings answered earlier unchanged when it releases', () => {
    const before = { ...process.env }
    const lease = storeCredentials('issuer', new Map([['DJS_ISSUER_SERVICE_TOKEN', TOKEN]]))!
    releaseCredentials(lease)
    expect({ ...process.env }).toEqual(before)
    expect(process.env.DJS_ISSUER_SERVICE_TOKEN).toBeUndefined()
  })
})
