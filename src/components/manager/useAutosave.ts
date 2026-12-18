'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'

// The browser side of autosave (autosave.ts decides when): whether the browser is online, and a run delayed
// until a key has stopped changing.

function subscribeToConnection(onChange: () => void) {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

/** The browser's connection state; online on the server's render. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeToConnection, () => navigator.onLine, () => true)
}

/** Runs `run` once, `delay` ms after `key` last changed while `active`; a new key or the loss of `active` cancels it. */
export function useDelayedRun(active: boolean, key: string, delay: number, run: () => void): void {
  const latest = useRef(run)
  useEffect(() => { latest.current = run })
  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => latest.current(), delay)
    return () => window.clearTimeout(timer)
  }, [active, key, delay])
}
