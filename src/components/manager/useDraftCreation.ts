'use client'

import { useEffect, useState } from 'react'

import { createEndpoint, legacyPendingKey, parsePending, pendingKey, releasePending, submitDraft, type CreateResult } from './create-draft-submission'

export type FoundDraft = { readonly productId: number; readonly stableId: string }

export const creationStorageUnavailable = 'Le stockage du navigateur est indisponible. La création est désactivée pour éviter un doublon.'

// The creation's lock and receipt check, moved unchanged in behaviour from the former five-field creation form: every
// answer but a confirmed creation keeps the request locked in browser storage; a lookup by its operation id may confirm
// it; only an explicit acknowledgment releases it. A confirmed receipt names the product this request created, which
// the editor then saves to.
export function useDraftCreation(enabled: boolean) {
  const [available, setAvailable] = useState(false)
  const [pending, setPending] = useState('')
  const [message, setMessage] = useState('')
  const [receiptAbsent, setReceiptAbsent] = useState(false)
  const [found, setFound] = useState<FoundDraft | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => {
      try { setPending(localStorage.getItem(legacyPendingKey) ?? localStorage.getItem(pendingKey) ?? ''); setAvailable(true) }
      catch { setMessage(creationStorageUnavailable) }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [enabled])

  async function reconcile(value: string): Promise<FoundDraft | null> {
    setFound(null)
    setReceiptAbsent(false)
    setAcknowledged(false)
    const operation = parsePending(value)
    if (!operation) { setMessage('Ancienne demande sans reçu : son résultat reste incertain. Vérifiez manuellement avant de l’abandonner.'); return null }
    setMessage('Vérification du reçu…')
    setChecking(true)
    try {
      const response = await fetch(`${createEndpoint}?operationId=${encodeURIComponent(operation.operationId)}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) })
      const data: unknown = await response.json()
      if (!response.ok || !data || typeof data !== 'object' || !('found' in data)) throw new Error()
      if (data.found === true && 'productId' in data && Number.isSafeInteger(data.productId) && 'stableId' in data && typeof data.stableId === 'string') {
        if (!releasePending(localStorage, value, true)) throw new Error()
        const confirmed = { productId: data.productId as number, stableId: data.stableId }
        setPending('')
        setFound(confirmed)
        setMessage('Reçu confirmé pour cette demande.')
        return confirmed
      }
      if (data.found === false) {
        setReceiptAbsent(true)
        setMessage('Aucun reçu trouvé pour le moment. La demande peut encore aboutir. Pour réessayer avec la même clé, gardez exactement la même référence et les mêmes textes, puis enregistrez.')
        return null
      }
      throw new Error()
    } catch {
      setMessage('Vérification indisponible. La demande peut encore aboutir.')
      return null
    } finally { setChecking(false) }
  }

  /** Sends the creation (a retry of the pending request when one waits); answers its result and any confirmed receipt. */
  async function create(form: FormData): Promise<{ readonly result: CreateResult; readonly found: FoundDraft | null }> {
    setMessage('')
    let result: CreateResult
    try {
      result = await submitDraft(form, location.origin, localStorage, fetch, setPending, Boolean(pending))
    } catch {
      setAvailable(false)
      setMessage('La création est indisponible. Vérifiez le stockage du navigateur avant de réessayer.')
      return { result: { state: 'unavailable' }, found: null }
    }
    if (result.state === 'created') { setPending(''); setReceiptAbsent(false); return { result, found: null } }
    if (result.state === 'uncertain' || result.state === 'blocked') {
      setPending(result.slug)
      return { result, found: await reconcile(result.slug) }
    }
    if (result.state === 'slug-mismatch') setMessage('La référence doit correspondre exactement à celle de la demande initiale. Corrigez-la et réessayez.')
    else if (result.state === 'conflict') setMessage('La demande a été refusée. Vérifiez les champs et le reçu ; la demande initiale reste en attente.')
    else if (result.state === 'prepare-failed') setMessage('Impossible de préparer l’enregistrement. Vérifiez les champs et votre connexion.')
    else { setAvailable(false); setMessage('La création est indisponible. Vérifiez le stockage du navigateur avant de réessayer.') }
    return { result, found: null }
  }

  function release() {
    if (releasePending(localStorage, pending, acknowledged)) {
      setPending('')
      setReceiptAbsent(false)
      setFound(null)
      setAcknowledged(false)
      setMessage('Blocage levé à votre demande. Le résultat précédent reste incertain.')
    } else setMessage('Impossible de lever le blocage. Vérifiez à nouveau le catalogue.')
  }

  const operation = parsePending(pending)
  return {
    /** Browser storage was read: creation may be sent. */
    available,
    pending,
    /** The pending request's reference, which a retry must keep. */
    pendingSlug: operation?.slug ?? null,
    message,
    found,
    acknowledged,
    setAcknowledged,
    checking,
    /** A request waits whose outcome is unknown: no new creation until its receipt is absent or it is released. */
    blocked: Boolean(pending) && (!operation || !receiptAbsent),
    create,
    check: () => reconcile(pending),
    release,
  }
}
