'use client'

import { useEffect, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react'

import type { ToastMessage } from './v2/Toast'

// The answers of the collection routes, in French. Temporary copy until
// stable error codes exist: only a message listed here is recognized, and a
// server text is never shown. The status is read before the body, and nothing is
// stated about a change the server did not confirm.

export type CollectionField = 'nameFr' | 'nameAr' | 'stableId'

export type CollectionOutcome =
  | { kind: 'confirmed'; body: Record<string, unknown> }
  | { kind: 'refused'; message: string; field?: CollectionField }
  | { kind: 'uncertain' }

/** A request with no answer ends here, so a dialog cannot wait forever. */
export const collectionTimeoutMs = 30_000

const missing = (message: string, field?: CollectionField) => ({ message, field })

export const recognizedCollectionMessages: Record<string, { message: string; field?: CollectionField }> = {
  'Invalid origin': missing('Cette requête a été refusée. Rechargez la page, puis réessayez.'),
  'Sign in as the owner': missing('Votre session n’est plus valide. Reconnectez-vous, puis réessayez.'),
  'Invalid collection': missing('Cette collection est introuvable. Revenez à la liste des collections.'),
  'Collection not found': missing('Cette collection est introuvable : elle a peut-être été supprimée. Revenez à la liste des collections.'),
  'Send the collection as JSON': missing('Cette requête n’a pas pu être lue. Rechargez la page, puis réessayez.'),
  'French collection name is required': missing('Saisissez le nom en français.', 'nameFr'),
  'Arabic collection name is required': missing('Saisissez le nom en arabe.', 'nameAr'),
  'Collection names are limited to 120 characters': missing('Un nom compte 120 caractères au plus.'),
  'Use a lowercase identifier with hyphens (120 characters maximum)': missing('Minuscules, chiffres et tirets seulement, 120 caractères au plus, par ex. heritage.', 'stableId'),
  'Identifier cannot change': missing('L’identifiant d’une collection ne change pas après sa création.', 'stableId'),
  'This identifier is already used by another collection': missing('Cet identifiant est déjà utilisé. Choisissez-en un autre.', 'stableId'),
  // The refusal also covers products tied only by their saved versions, which a move does not free.
  'This collection is used by a product': missing('Des bijoux utilisent cette collection, brouillons et versions enregistrées compris. Elle sera libérée une fois ces bijoux supprimés ; seul un brouillon jamais publié peut l’être.'),
  'Choose at least one product': missing('Choisissez au moins un bijou.'),
  'Choose at most 100 products at once': missing('Choisissez 100 bijoux au plus à la fois.'),
  'A selected product no longer exists': missing('Un des bijoux choisis n’existe plus. Rechargez la page, puis réessayez.'),
  'A published product with a pending draft cannot be moved. Publish or review its draft first.': missing('Rien n’a été déplacé : un bijou publié a des modifications en attente. Les déplacer publierait un texte non approuvé. Publiez ou révisez d’abord ces modifications.'),
  'A published product cannot move to a draft collection. Publish the collection first.': missing('Rien n’a été déplacé : un bijou publié ne peut pas rejoindre une collection en brouillon. Publiez d’abord la collection.'),
  'Some product fields are invalid. Please check your entries.': missing('Certains champs sont invalides. Vérifiez vos saisies.'),
  'Unable to save the collection. Please try again or contact support.': missing('La collection n’a pas été enregistrée. Réessayez dans un instant.'),
  'Unable to delete the collection. Please try again or contact support.': missing('La collection n’a pas été supprimée. Réessayez dans un instant.'),
  // The Manager's database role may not run this native write; nothing was changed.
  'Collection changes are not enabled yet': missing('Les modifications de collections ne sont pas encore activées : rien n’a été enregistré.'),
  'Collection deletion is not enabled yet': missing('La suppression des collections n’est pas encore activée : rien n’a été supprimé.'),
  'Unable to move the products. Please try again or contact support.': missing('Aucun bijou n’a été déplacé. Réessayez dans un instant.'),
  // The native writer's conflict (a product changed since the page read it).
  'This product changed in another window. Reload the page before saving again.': missing('Un des bijoux a changé entre-temps. Rien n’a été déplacé : rechargez la page, puis réessayez.'),
  'The Manager is temporarily unavailable. Please try again.': missing('Le gestionnaire est momentanément indisponible. Réessayez dans un instant.'),
}

/**
 * Why a collection cannot be deleted. Every product saved with the collection
 * keeps it in its saved versions, so moving products away never frees it; deleting them does,
 * and the Manager deletes only never-published drafts.
 */
export function deleteBlockedReason(used: number, history: number): string {
  // Each sentence is written inside the template, where the Manager's Arabic catalogue reads it.
  const one = used + history === 1
  if (used > 0) {
    return `Impossible : ${used === 1 ? '1 bijou l’utilise' : `${used} bijoux l’utilisent`}, brouillons compris${history === 0 ? '' : history === 1 ? ', et 1 autre y reste lié' : `, et ${history} autres y restent liés`}. ${one
      ? 'Même déplacé, il reste lié à cette collection par ses versions enregistrées.'
      : 'Même déplacés, ils restent liés à cette collection par leurs versions enregistrées.'} ${one
      ? 'La collection sera libérée une fois ce bijou supprimé ; seul un brouillon jamais publié peut l’être.'
      : 'La collection sera libérée une fois ces bijoux supprimés ; seul un brouillon jamais publié peut l’être.'}`
  }
  if (history > 0) {
    return `Impossible : ${history === 1
      ? '1 bijou reste lié à cette collection par ses versions enregistrées, même s’il n’en fait plus partie.'
      : `${history} bijoux restent liés à cette collection par leurs versions enregistrées, même s’ils n’en font plus partie.`} ${one
      ? 'La collection sera libérée une fois ce bijou supprimé ; seul un brouillon jamais publié peut l’être.'
      : 'La collection sera libérée une fois ces bijoux supprimés ; seul un brouillon jamais publié peut l’être.'}`
  }
  return 'Impossible : des versions enregistrées, sans bijou associé, utilisent encore cette collection. Le gestionnaire ne peut pas la libérer.'
}

export const uncertainTitle = 'Changement non confirmé'
export const uncertainText = 'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce changement a été appliqué. Ce qui est affiché est le dernier état connu. Rechargez la page avant de réessayer.'

function refusalOfStatus(status: number): string {
  if (status === 401) return recognizedCollectionMessages['Sign in as the owner'].message
  if (status === 403) return recognizedCollectionMessages['Invalid origin'].message
  if (status === 404) return recognizedCollectionMessages['Collection not found'].message
  return 'Le serveur a refusé ce changement. Rechargez la page, puis réessayez.'
}

/** `answer` is null when no response arrived; `body` is null when it could not be read. */
export function collectionOutcome(answer: { status: number; body: unknown } | null, confirmed: (body: Record<string, unknown>) => boolean): CollectionOutcome {
  if (!answer) return { kind: 'uncertain' }
  const { status, body } = answer
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (status >= 200 && status < 300) return confirmed(fields) ? { kind: 'confirmed', body: fields } : { kind: 'uncertain' }
  const known = typeof fields.error === 'string' && Object.hasOwn(recognizedCollectionMessages, fields.error) ? recognizedCollectionMessages[fields.error] : undefined
  // The routes' own failures are listed; any other 5xx, a gateway's for example, says nothing about the write.
  if (status >= 500) return known ? { kind: 'refused', ...known } : { kind: 'uncertain' }
  if (status >= 400) return known ? { kind: 'refused', ...known } : { kind: 'refused', message: refusalOfStatus(status) }
  return { kind: 'uncertain' }
}

export async function sendCollectionRequest(url: string, method: 'POST' | 'PUT' | 'DELETE', payload: unknown, confirmed: (body: Record<string, unknown>) => boolean): Promise<CollectionOutcome> {
  try {
    const response = await fetch(url, { method, credentials: 'same-origin', headers: payload === undefined ? undefined : { 'Content-Type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(collectionTimeoutMs) })
    const body: unknown = await response.json().catch(() => null)
    return collectionOutcome({ status: response.status, body }, confirmed)
  } catch {
    // A lost response does not mean nothing changed.
    return collectionOutcome(null, confirmed)
  }
}

const subscribeToNothing = () => () => undefined
const whenHydrated = () => true
const beforeHydration = () => false

/** False in the server's HTML and while React hydrates: a control waits until its handler exists. */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribeToNothing, whenHydrated, beforeHydration)
}

const flashKey = 'manager-collection-flash'

/** Called only after the server confirmed a change, just before leaving for another page. */
export function rememberCollectionFlash(message: string) {
  try { sessionStorage.setItem(flashKey, message) } catch { /* Storage may be blocked: the page itself shows the result. */ }
}

/** Shows that confirmation once on the next page. A reload shows nothing, so it never claims what it did not witness. */
export function useCollectionFlash(setToasts: Dispatch<SetStateAction<ToastMessage[]>>) {
  useEffect(() => {
    // The live region must be in the page before its toast arrives, or screen readers stay silent.
    const timer = window.setTimeout(() => {
      try {
        const message = sessionStorage.getItem(flashKey)
        if (!message) return
        sessionStorage.removeItem(flashKey)
        setToasts((shown) => [...shown, { id: 'flash', tone: 'success', message }])
      } catch { /* Nothing to show. */ }
    }, 100)
    return () => window.clearTimeout(timer)
  }, [setToasts])
}
