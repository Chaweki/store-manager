// The process-local credential store.
//
// The credentials a process reads from its files (src/cms/credential-files.ts) are kept here, in memory, and never put
// into `process.env`. That keeps them out of the environment every child process inherits, out of anything that copies
// or prints `process.env`, and out of the process's environment table. Readers ask for the process's settings
// (runtimeSettings: the environment with the stored credentials over it, as a new object) or one credential
// (credentialValue); nothing writes back.
//
// Process-local means one store per process: it lives on `globalThis`, so the separately bundled modules of one Next.js
// server (its instrumentation hook, its routes, Payload's configuration) share it, and nothing outside the process sees
// it. It is filled once (storeCredentials), by the process's own start-up, and only for one process role. A start-up that
// fails after filling it releases what it stored (releaseCredentials, with the lease storeCredentials answered).
//
// This module imports nothing, so that every reader can import it without a cycle.
type Environment = Record<string, string | undefined>

/**
 * The handle one call of storeCredentials gets when it fills the store: only its holder can release what that call
 * stored (releaseCredentials). Opaque; it holds no value.
 */
export type CredentialLease = { readonly kind: 'credential-lease' }

type Store = { readonly holder: string; readonly values: Map<string, string>; readonly lease: CredentialLease }

const SLOT = '__djsV205CredentialStore'

function slot(): Record<string, Store | undefined> {
  return globalThis as unknown as Record<string, Store | undefined>
}

/** A fixed refusal of the store (no value). */
export class CredentialStoreRefusal extends Error {}

/**
 * Keeps `values` (credential name → secret) as this process's credentials of `holder`. Once per process: the same
 * holder again changes nothing and answers null (this call stored nothing), another holder is refused. A call that fills
 * the store answers its lease, with which its caller can release exactly what it stored (releaseCredentials).
 */
export function storeCredentials(holder: string, values: ReadonlyMap<string, string>): CredentialLease | null {
  const current = slot()[SLOT]
  if (current) {
    if (current.holder !== holder) throw new CredentialStoreRefusal('This process already holds another process\'s credentials')
    return null
  }
  const lease: CredentialLease = Object.freeze({ kind: 'credential-lease' })
  slot()[SLOT] = Object.freeze({ holder, values: new Map(values), lease })
  return lease
}

/**
 * Releases the credentials one call stored (a start-up that fails after loading must not keep them). Only while the
 * store still holds what that call stored, under `lease`: credentials another call stored (an earlier start-up that
 * succeeded, another holder) are never released by it. Empties the stored map, then removes it; answers whether it
 * released anything.
 *
 * Its limit: the store drops every reference it holds, so nothing in this process reads the values through it again.
 * JavaScript strings are immutable and cannot be overwritten; the garbage collector reclaims their memory, it does not
 * erase it. Until then a debugger, a core dump or root can still find them.
 */
export function releaseCredentials(lease: CredentialLease): boolean {
  const current = slot()[SLOT]
  if (!current || current.lease !== lease) return false
  current.values.clear()
  delete slot()[SLOT]
  return true
}

/** The role whose credentials this process holds, or null when it has loaded none. */
export function credentialHolder(): string | null {
  return slot()[SLOT]?.holder ?? null
}

/** The names of the credentials this process holds (never their values). */
export function storedCredentialNames(): string[] {
  return [...(slot()[SLOT]?.values.keys() ?? [])].sort()
}

/** One credential: the stored one, or else the variable of `env` (local and test modes keep their variables). */
export function credentialValue(name: string, env: Environment = process.env): string | undefined {
  return slot()[SLOT]?.values.get(name) ?? env[name]
}

/**
 * This process's settings: a new object holding `env` (this process's environment by default) with the stored
 * credentials over it. Validators read it instead of `process.env`; `process.env` itself is never written.
 */
export function runtimeSettings(env: Environment = process.env): Environment {
  const settings: Environment = { ...env }
  for (const [name, value] of slot()[SLOT]?.values ?? []) settings[name] = value
  return settings
}

/** Forgets the stored credentials, whoever stored them (the unit tests, between cases). */
export function forgetCredentials(): void {
  slot()[SLOT]?.values.clear()
  delete slot()[SLOT]
}
