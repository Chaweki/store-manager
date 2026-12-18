import type { EditorField } from './product-editor-model'

// Temporary French copy for the server's English messages, until
// stable error codes exist. Only a message listed here is recognized,
// and a server text is never shown: anything else gets the French text of its
// HTTP status. A unit test fails when a route gains a message this list lacks.

/** `uncertain`: the server may have saved, so neither outcome can be stated. */
export type SaveFailure = { message: string; field?: EditorField; uncertain?: boolean; conflict?: boolean }

export const lostResponseMessage = 'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce brouillon a été enregistré. Vérifiez sa dernière version avant de réessayer.'
export const uncertainSave: SaveFailure = { message: lostResponseMessage, uncertain: true }

const session: SaveFailure = { message: 'Votre session n’est plus valide. Vos saisies restent dans ce formulaire : reconnectez-vous dans un autre onglet, puis réessayez.' }
const retry: SaveFailure = { message: 'L’enregistrement a échoué. Vos saisies sont encore dans le formulaire. Réessayez dans un instant.' }
const invalidPhoto: SaveFailure = { message: 'Cette photo est refusée. Utilisez une image JPEG, PNG ou WebP valide de 4 Mo au plus, entre 400 et 8 000 px de côté.', field: 'photo' }

export const recognizedServerMessages: Record<string, SaveFailure> = {
  'Restore a version as a draft before publishing': { message: 'Restaurez la version en brouillon avant de la publier.' },
  'Pricing method is required': { message: 'Choisissez une méthode de prix.', field: 'pricingMethod' },
  'Invalid pricing method': { message: 'Choisissez une méthode de prix valide.', field: 'pricingMethod' },
  // Only an activation sets a calculated price.
  'A calculated price is set only by its activation': { message: 'Un prix calculé ne se choisit pas ici : il s’active depuis la page Prix calculé, après approbation. Choisissez un prix fixe ou personnalisé.', field: 'pricingMethod' },
  'Enter a valid positive custom price': { message: 'Saisissez un prix personnalisé positif.', field: 'customPrice' },
  'Custom price reason is too long': { message: 'Le motif est trop long.', field: 'customPriceReason' },
  'Custom price requires an amount and reason': { message: 'Saisissez le montant et le motif du prix personnalisé.', field: 'customPriceReason' },
  'Custom price must be a positive whole number of minor units': { message: 'Saisissez un prix personnalisé positif.', field: 'customPrice' },
  'Custom price requires a reason': { message: 'Saisissez un motif pour le prix personnalisé.', field: 'customPriceReason' },
  'Custom pricing requires a fixed reference, custom price and reason': { message: 'Saisissez le prix fixe de référence, le prix personnalisé et son motif.', field: 'customPrice' },
  'Invalid origin': { message: 'Cette requête a été refusée. Rechargez la page, puis réessayez.' },
  'Sign in as the owner': session,
  'Send the product form as multipart form data': retry,
  'Invalid product': { message: 'Ce bijou est introuvable. Revenez à la liste des produits.' },
  'Product not found': { message: 'Ce bijou est introuvable : il a peut-être été supprimé. Revenez à la liste des produits.' },
  'Use a lowercase Latin slug with hyphens (120 characters maximum)': { message: 'Minuscules, chiffres et tirets seulement, par ex. bague-etoile.', field: 'slug' },
  'Slug must use lowercase Latin letters, digits and hyphens': { message: 'Minuscules, chiffres et tirets seulement, par ex. bague-etoile.', field: 'slug' },
  'This URL identifier is already used by another product. Check the product list before trying again.': { message: 'Cette référence est déjà utilisée par un autre bijou. Vérifiez la liste des produits avant de réessayer.', field: 'slug' },
  'Both languages and image descriptions are required': { message: 'Le français, l’arabe et les descriptions de la photo sont requis.' },
  'Text exceeds the allowed length': { message: 'Un texte dépasse la longueur autorisée.' },
  'Some product fields are invalid. Please check your entries.': { message: 'Certains champs sont invalides. Vérifiez vos saisies.' },
  'Choose a collection and scene': { message: 'Choisissez une collection et une scène.', field: 'collection' },
  'Selected collection or scene is unavailable': { message: 'Cette collection ou cette scène n’est plus disponible. Choisissez-en une autre.', field: 'collection' },
  'Enter a positive fixed price with at most two decimals': { message: 'Saisissez un montant positif, par ex. 2 900,00.', field: 'price' },
  'Price must be a positive whole number of cents': { message: 'Saisissez un montant positif, par ex. 2 900,00.', field: 'price' },
  'This installation sells in EUR only': { message: 'Cette installation vend uniquement en EUR.', field: 'price' },
  'Currency or price change refused': { message: 'Le prix ou la devise a changé. Rechargez la page avant de réessayer.', field: 'price' },
  'Store currency is unavailable': { message: 'La devise est indisponible. Rechargez la page avant de réessayer.', field: 'price' },
  'Product currency must match the store currency': { message: 'La devise a changé. Rechargez la page avant de saisir à nouveau le prix.', field: 'price' },
  'Stored product currency does not match the store currency': { message: 'La devise du prix enregistré ne correspond pas à la boutique. Vérifiez ce bijou avant de continuer.', field: 'price' },
  'Stable ID cannot change': { message: 'L’identifiant interne de ce bijou ne peut pas changer.' },
  'Enter at least one detail before saving': { message: 'Saisissez au moins une information avant d’enregistrer.' },
  'Image descriptions need a photo': { message: 'Ajoutez la photo, ou videz ses descriptions.', field: 'photo' },
  'Draft editing with photos is unavailable in this Manager runtime': { message: 'La modification des brouillons avec photo est indisponible pour le moment.', field: 'photo' },
  'Scene-linked draft editing is unavailable in this Manager runtime': { message: 'La modification des bijoux liés à une scène est indisponible pour le moment.', field: 'scene' },
  'A photo needs both image descriptions': { message: 'Décrivez la photo en français et en arabe : elle s’enregistre avec ses deux descriptions.', field: 'altFr' },
  'A product can have at most 10 photos': { message: 'Un bijou peut avoir 10 photos au plus.', field: 'photo' },
  'A photo can appear only once on a product': { message: 'Cette photo figure déjà sur ce bijou.', field: 'photo' },
  'Selected photo is unavailable': { message: 'Une de ces photos n’est plus disponible. Retirez-la, puis réessayez.', field: 'photo' },
  'This photo belongs to another product': { message: 'Une de ces photos appartient à un autre bijou. Retirez-la, puis réessayez.', field: 'photo' },
  'Photo storage is temporarily unavailable': { message: 'Le stockage des photos ne répond pas. Rien n’a été enregistré ; réessayez dans un instant.', field: 'photo' },
  'Every photo needs both image descriptions': { message: 'Un bijou publié reste complet : décrivez chaque photo en français et en arabe.', field: 'photo' },
  'A published product keeps at least one photo': { message: 'Un bijou publié garde au moins une photo.', field: 'photo' },
  'This product changed in another window. Reload the page before saving again.': { conflict: true, message: 'Ce bijou a changé dans une autre fenêtre. Rechargez la page avant d’enregistrer : vos saisies ici ne sont pas envoyées.' },
  'This photo is attached to a product': { message: 'Cette photo est déjà rattachée à un bijou.', field: 'photo' },
  'Send the photo as multipart form data': { message: 'L’envoi a échoué. Réessayez dans un instant.', field: 'photo' },
  'Photo not found': { message: 'Cette photo est introuvable.', field: 'photo' },
  'Photo deletion is unavailable': { message: 'La suppression des photos est indisponible.', field: 'photo' },
  'The photo could not be saved. It may remain in media storage without a record and needs manual review.': { message: 'L’envoi a échoué. Le fichier est peut-être resté dans le stockage et doit être vérifié manuellement.', field: 'photo' },
  'The photo could not be removed. Please try again.': { message: 'La photo n’a pas été retirée. Réessayez dans un instant.', field: 'photo' },
  'Only a never-published draft can be deleted': { message: 'Seul un brouillon jamais publié peut être supprimé.' },
  'A product with calculated price drafts cannot be deleted': { message: 'Ce bijou a un historique de prix calculé : il ne peut pas être supprimé. Cet historique reste conservé.' },
  'Unable to delete the draft. Please try again or contact support.': { message: 'Le brouillon n’a pas été supprimé. Réessayez dans un instant.' },
  'Choose a JPEG, PNG or WebP photo under 4 MB': invalidPhoto,
  'Image is empty, incomplete or exceeds 4 MB': { message: 'Cette photo est vide, incomplète ou dépasse 4 Mo.', field: 'photo' },
  'Upload a valid JPEG, PNG or WebP image between 400 and 8000 pixels per side': invalidPhoto,
  'Use a safe image filename of at most 121 characters': { message: 'Le nom de ce fichier est refusé. Renommez-le avec des lettres et des chiffres, puis réessayez.', field: 'photo' },
  'Image MIME type or extension does not match its content': { message: 'Le contenu de ce fichier ne correspond pas à son extension. Le fichier est refusé.', field: 'photo' },
  'Use the photo editor to change photos': { message: 'Utilisez l’éditeur de photos pour modifier les photos du bijou.' },
  'Draft save failed and cleanup needs manual review in Payload admin': { message: 'Le brouillon n’a pas pu être enregistré et son nettoyage doit être vérifié manuellement dans Payload admin.' },
  'Draft save failed. The photo may remain in media storage without a record and needs manual review.': { message: 'Le brouillon n’a pas pu être enregistré. La photo est peut-être restée dans le stockage sans fiche : une vérification manuelle est nécessaire.' },
  'Unable to save the draft. Please try again or contact support.': retry,
  'The Manager is temporarily unavailable. Please try again.': { message: 'Le gestionnaire est momentanément indisponible. Vos saisies sont encore dans le formulaire. Réessayez dans un instant.' },
}

function failureOfStatus(status: number): SaveFailure {
  // The routes' own failures are listed above; any other 5xx, a gateway's for example, says nothing about the write.
  if (status >= 500) return uncertainSave
  if (status === 401) return session
  if (status === 403) return recognizedServerMessages['Invalid origin']
  if (status === 404) return recognizedServerMessages['Product not found']
  if (status === 400 || status === 413 || status === 422) return { message: 'Le serveur a refusé ces informations. Vérifiez vos saisies, puis réessayez.' }
  return retry
}

export function saveFailure(status: number, serverError: unknown): SaveFailure {
  if (typeof serverError === 'string' && Object.hasOwn(recognizedServerMessages, serverError)) return recognizedServerMessages[serverError]
  return failureOfStatus(status)
}
