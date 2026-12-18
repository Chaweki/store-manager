import { recognizedServerMessages } from './product-editor-errors'

// The answers of the existing publish route, in French. Only a message
// listed here is recognized, and a server text is never shown. The status is read
// before the body: a refusal is a refusal even when its body is unreadable, and
// nothing is stated about a change the server did not confirm.

export type PublicationAction = 'publish' | 'hide'

export type PublicationOutcome =
  | { kind: 'confirmed' }
  | { kind: 'refused'; message: string; editable?: boolean }
  | { kind: 'uncertain' }

/** A request with no answer ends here, so the dialog cannot wait forever. */
export const publicationTimeoutMs = 30_000

const editable = (message: string) => ({ message, editable: true })
const shared = (server: string) => recognizedServerMessages[server].message

/** Temporary French copy until stable error codes exist. */
export const recognizedPublicationMessages: Record<string, { message: string; editable?: boolean }> = {
  'Restore a version as a draft before publishing': editable(shared('Restore a version as a draft before publishing')),
  'Custom price reason is too long': editable(shared('Custom price reason is too long')),
  'Invalid pricing method': editable(shared('Invalid pricing method')),
  'Custom price must be a positive whole number of minor units': editable(shared('Custom price must be a positive whole number of minor units')),
  'Custom price requires a reason': editable(shared('Custom price requires a reason')),
  'Custom pricing requires a fixed reference, custom price and reason': editable(shared('Custom pricing requires a fixed reference, custom price and reason')),
  'Invalid origin': { message: shared('Invalid origin') },
  'Sign in as the owner': { message: 'Votre session n’est plus valide. Reconnectez-vous, puis réessayez.' },
  'Invalid product': { message: shared('Invalid product') },
  'Product not found': { message: shared('Product not found') },
  'Invalid action': { message: 'Cette action n’est pas reconnue. Rechargez la page, puis réessayez.' },
  'Publishing requires fr name': editable('Ajoutez le nom en français pour publier ce bijou.'),
  'Publishing requires fr description': editable('Ajoutez la description en français pour publier ce bijou.'),
  'Publishing requires ar name': editable('Ajoutez le nom en arabe pour publier ce bijou.'),
  'Publishing requires ar description': editable('Ajoutez la description en arabe pour publier ce bijou.'),
  'Publishing requires a collection, scene, primary image and fixed price': editable('Ajoutez une collection, une scène, une photo et un prix pour publier ce bijou.'),
  'Publishing requires an available collection, scene and complete image': editable('La collection, la scène ou la photo n’est plus disponible ou est incomplète. Vérifiez ce bijou, puis réessayez.'),
  'Currency or price change refused': editable(shared('Currency or price change refused')),
  'Store currency is unavailable': { message: shared('Store currency is unavailable') },
  'Product currency must match the store currency': editable(shared('Product currency must match the store currency')),
  'Stored product currency does not match the store currency': editable(shared('Stored product currency does not match the store currency')),
  'Stable ID cannot change': { message: shared('Stable ID cannot change') },
  'Slug must use lowercase Latin letters, digits and hyphens': editable(shared('Slug must use lowercase Latin letters, digits and hyphens')),
  'This installation sells in EUR only': editable(shared('This installation sells in EUR only')),
  'Price must be a positive whole number of cents': editable(shared('Price must be a positive whole number of cents')),
  'This URL identifier is already used by another product. Check the product list before trying again.': editable(shared('This URL identifier is already used by another product. Check the product list before trying again.')),
  'Some product fields are invalid. Please check your entries.': editable(shared('Some product fields are invalid. Please check your entries.')),
  'Publishing requires a final reference': editable('Choisissez une référence définitive pour publier ce bijou.'),
  'Only a never-published draft can be deleted': { message: 'Seul un brouillon jamais publié peut être supprimé.' },
  'A product with calculated price drafts cannot be deleted': { message: 'Ce bijou a un historique de prix calculé : il ne peut pas être supprimé. Cet historique reste conservé.' },
  'Unable to delete the draft. Please try again or contact support.': { message: 'Le brouillon n’a pas été supprimé. Réessayez dans un instant.' },
  'Only a published product can be hidden': { message: 'Ce bijou n’est plus publié : il n’y a rien à masquer. Rechargez la page pour voir son statut.' },
  // Calculated prices: publication checks the approval again, and only an activation sets the calculated fields.
  'The calculated price is no longer approved for sale': { message: 'Publication refusée : le prix calculé n’est plus valable (approbation, calcul, examen ou cours de l’or changé). Rien n’a été publié. Ouvrez la page Prix calculé pour voir pourquoi, ou revenez au prix fixe ou personnalisé dans l’éditeur.' },
  'A calculated price is set only by its activation': editable('Un prix calculé ne se choisit pas dans l’éditeur : il s’active depuis la page Prix calculé, après approbation.'),
  'Unable to change the publication status. Please try again or contact support.': { message: 'Le changement n’a pas été appliqué. Réessayez dans un instant.' },
  // The native writer's conflict (a product changed since the page read it).
  'This product changed in another window. Reload the page before saving again.': { message: 'Ce bijou a changé entre-temps. Rien n’a été modifié : rechargez la page, puis réessayez.' },
  'The Manager is temporarily unavailable. Please try again.': { message: 'Le gestionnaire est momentanément indisponible. Réessayez dans un instant.' },
}

function recognized(error: unknown) {
  return typeof error === 'string' && Object.hasOwn(recognizedPublicationMessages, error) ? recognizedPublicationMessages[error] : undefined
}

function refusalOfStatus(status: number): string {
  if (status === 401) return recognizedPublicationMessages['Sign in as the owner'].message
  if (status === 403) return recognizedPublicationMessages['Invalid origin'].message
  if (status === 404) return recognizedPublicationMessages['Product not found'].message
  return 'Le serveur a refusé ce changement. Rechargez la page, puis réessayez.'
}

function outcomeOf(answer: { status: number; body: unknown } | null, confirmed: (fields: { status?: unknown; id?: unknown }) => boolean): PublicationOutcome {
  if (!answer) return { kind: 'uncertain' }
  const { status, body } = answer
  const fields = body && typeof body === 'object' ? body as { status?: unknown; id?: unknown; error?: unknown } : {}
  if (status >= 200 && status < 300) return confirmed(fields) ? { kind: 'confirmed' } : { kind: 'uncertain' }
  const known = recognized(fields.error)
  // The routes' own failures are listed; any other 5xx, a gateway's for example, says nothing about the write.
  if (status >= 500) return known ? { kind: 'refused', ...known } : { kind: 'uncertain' }
  if (status >= 400) return known ? { kind: 'refused', ...known } : { kind: 'refused', message: refusalOfStatus(status) }
  return { kind: 'uncertain' }
}

/** `answer` is null when no response arrived; `body` is null when it could not be read. */
export function publicationOutcome(action: PublicationAction, answer: { status: number; body: unknown } | null): PublicationOutcome {
  return outcomeOf(answer, (fields) => fields.status === (action === 'publish' ? 'published' : 'draft'))
}

/** Deleting a draft that was never published, answered like a publication. */
export async function requestDraftDelete(id: number): Promise<PublicationOutcome> {
  try {
    const response = await fetch(`/manager/api/products/${id}`, { method: 'DELETE', credentials: 'same-origin', signal: AbortSignal.timeout(publicationTimeoutMs) })
    const body: unknown = await response.json().catch(() => null)
    return outcomeOf({ status: response.status, body }, (fields) => fields.id === id)
  } catch {
    return outcomeOf(null, () => false)
  }
}

export async function requestPublication(id: number, action: PublicationAction): Promise<PublicationOutcome> {
  try {
    const response = await fetch(`/manager/api/products/${id}/publish`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }), signal: AbortSignal.timeout(publicationTimeoutMs) })
    const body: unknown = await response.json().catch(() => null)
    return publicationOutcome(action, { status: response.status, body })
  } catch {
    // A lost response does not mean nothing changed.
    return publicationOutcome(action, null)
  }
}

export const publicationCopy = {
  publish: {
    trigger: 'Publier…',
    title: (name: string) => `Publier « ${name} » ?`,
    action: 'Publier maintenant',
    confirmed: 'Ce bijou est publié.',
    refused: 'Publication impossible',
    uncertain: 'Publication non confirmée',
    uncertainText: 'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce bijou a été publié. L’état affiché est le dernier connu. Rechargez la page avant de réessayer.',
  },
  hide: {
    trigger: 'Masquer',
    title: (name: string) => `Masquer « ${name} » ?`,
    action: 'Masquer le bijou',
    confirmed: 'Ce bijou est masqué : il repasse en brouillon.',
    refused: 'Masquage impossible',
    uncertain: 'Masquage non confirmé',
    uncertainText: 'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce bijou a été masqué. L’état affiché est le dernier connu. Rechargez la page avant de réessayer.',
  },
  delete: {
    trigger: 'Supprimer le brouillon',
    title: (name: string) => `Supprimer « ${name} » ?`,
    action: 'Supprimer le brouillon',
    confirmed: 'Brouillon supprimé.',
    refused: 'Suppression impossible',
    uncertain: 'Suppression non confirmée',
    uncertainText: 'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce brouillon a été supprimé. L’état affiché est le dernier connu. Rechargez la page avant de réessayer.',
  },
} as const

/** The publication confirmation, worded to stay true for a published product with a pending draft, and for a closed store. */
export function publishDescription({ sceneName, collectionName, priceLabel }: { sceneName: string; collectionName: string; priceLabel: string }): string {
  return `Cette version sera publiée dans la vitrine, en français et en arabe, dans la scène ${sceneName} de la collection ${collectionName}, au prix de ${priceLabel}.`
}

export const publishReminders = ['Textes français et arabe publiés ensemble', 'Réversible : « Masquer » le repasse en brouillon']

export const deleteDescription = 'Ce brouillon n’a jamais été publié. Il sera supprimé définitivement. Ses photos restent conservées en privé, dans la photothèque.'

/** The hide confirmation's description. */
export const hideDescription = 'Le bijou disparaîtra de la vitrine et repassera en brouillon. Ses textes, photos et prix sont conservés ; vous pourrez le republier.'

/** With a pending draft, what is kept is that draft, not the version visitors see today. */
export const hidePendingNote = 'Ses modifications en brouillon sont conservées : c’est cette version que vous republierez.'
