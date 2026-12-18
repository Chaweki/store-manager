// The store-settings route's answers as the « Paramètres › Boutique » form reads them
// (src/cms/native-store-settings.ts), and the French texts of every field problem and refusal. An answer that is not one
// of these is 'failed': the screen never claims a save it cannot confirm. No server module here; the field rules are
// the shared ones of src/domain/store-settings.ts.

import { isStoredStoreSettings, STORE_SETTINGS_FIELDS, type StoreSettingsField, type StoreSettingsProblem, type StoreSettingsValues } from '@/domain/store-settings'

export type SavedStoreSettings = StoreSettingsValues & { readonly revision: number }

export type StoreSettingsOutcome =
  | { readonly status: 'saved'; readonly settings: SavedStoreSettings }
  | { readonly status: 'invalid'; readonly problems: Readonly<Partial<Record<StoreSettingsField, StoreSettingsProblem>>> }
  | { readonly status: 'stale' }
  | { readonly status: 'signed-out' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'failed' }

const PROBLEMS: readonly StoreSettingsProblem[] = ['required', 'too-long', 'characters', 'whatsapp-format', 'whatsapp-country-code', 'email-format', 'url-format', 'url-https', 'url-credentials']

function errorOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
}

/** The saved settings of a 200 answer: exactly the stored form and a positive revision, or nothing. */
function savedOf(body: unknown): SavedStoreSettings | null {
  const settings = typeof body === 'object' && body !== null ? (body as { settings?: unknown }).settings : undefined
  if (typeof settings !== 'object' || settings === null) return null
  const { revision, ...values } = settings as Record<string, unknown>
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1 || !isStoredStoreSettings(values)) return null
  return { ...values, revision }
}

/** The problems of a 400 answer, keeping only known fields and codes. */
function problemsOf(body: unknown): Partial<Record<StoreSettingsField, StoreSettingsProblem>> {
  const problems = typeof body === 'object' && body !== null ? (body as { problems?: unknown }).problems : undefined
  const known: Partial<Record<StoreSettingsField, StoreSettingsProblem>> = {}
  if (typeof problems !== 'object' || problems === null) return known
  for (const field of STORE_SETTINGS_FIELDS) {
    const problem = (problems as Record<string, unknown>)[field]
    if (typeof problem === 'string' && (PROBLEMS as readonly string[]).includes(problem)) known[field] = problem as StoreSettingsProblem
  }
  return known
}

export function storeSettingsOutcome(status: number, body: unknown): StoreSettingsOutcome {
  if (status === 200) {
    const settings = savedOf(body)
    return settings ? { status: 'saved', settings } : { status: 'failed' }
  }
  const error = errorOf(body)
  if (status === 400 && error === 'Invalid store settings') return { status: 'invalid', problems: problemsOf(body) }
  if (status === 409 && error === 'Store settings changed') return { status: 'stale' }
  if (status === 401 && error === 'Sign in as the owner') return { status: 'signed-out' }
  if (status === 503) return { status: 'unavailable' }
  return { status: 'failed' }
}

/** What the owner sees under a refused field. */
export function problemText(field: StoreSettingsField, problem: StoreSettingsProblem): string {
  if (problem !== 'too-long') return problemTexts[problem]
  return field === 'enquiryEmail' ? problemTexts['email-too-long'] : field === 'appointmentUrl' ? problemTexts['url-too-long'] : problemTexts['name-too-long']
}

// Labels in a map, so that the catalogue reads them (i18n/extract-messages.ts) and each has its Arabic.
const problemTexts: Record<Exclude<StoreSettingsProblem, 'too-long'> | 'name-too-long' | 'email-too-long' | 'url-too-long', string> = {
  required: 'Saisissez le nom de la boutique.',
  characters: 'Retirez les retours à la ligne et les caractères de contrôle.',
  'name-too-long': 'Le nom compte au plus 40 caractères.',
  'email-too-long': 'L’adresse compte au plus 254 caractères.',
  'url-too-long': 'Le lien compte au plus 500 caractères.',
  'whatsapp-country-code': 'Ajoutez l’indicatif du pays, par ex. +213 ou +33.',
  'whatsapp-format': 'Saisissez un numéro international de 8 à 15 chiffres, par ex. +213 555 12 34 56.',
  'email-format': 'Saisissez une adresse complète, par ex. contact@exemple.fr.',
  'url-https': 'Saisissez un lien complet commençant par https://.',
  'url-credentials': 'Retirez l’identifiant ou le mot de passe du lien.',
  'url-format': 'Saisissez le lien d’un site, par ex. https://rendez-vous.exemple.fr.',
}

/**
 * The confirmation of a save (live on save). The storefront reads the saved settings on its
 * next request. In local development the public storefront is closed and keeps the `store.ts` frame, so the text names
 * the owner's preview first.
 */
export const SAVED_MESSAGE = { tone: 'success', title: 'Paramètres enregistrés', text: 'Le nom et les coordonnées sont enregistrés. Ils apparaissent au prochain chargement de l’aperçu de la vitrine et de la vitrine publique, si elle est ouverte.' } as const

export type RefusalStatus = Exclude<StoreSettingsOutcome['status'], 'saved' | 'invalid'> | 'invalid-unnamed'

/** The title and text of a refusal: nothing was saved, except where the outcome is unknown. */
export function refusalMessage(status: RefusalStatus): { readonly tone: 'warning' | 'danger'; readonly title: string; readonly text: string } {
  return refusals[status]
}

const refusals: Record<RefusalStatus, { readonly tone: 'warning' | 'danger'; readonly title: string; readonly text: string }> = {
  stale: { tone: 'warning', title: 'Paramètres modifiés ailleurs', text: 'Ils ont été enregistrés depuis une autre fenêtre. Vos modifications ne sont pas enregistrées : rechargez la page pour voir la dernière version.' },
  'signed-out': { tone: 'danger', title: 'Session expirée', text: 'Votre session a expiré ou a été fermée : reconnectez-vous. Rien n’a été enregistré.' },
  unavailable: { tone: 'warning', title: 'Enregistrement indisponible', text: 'Le service est momentanément indisponible. Rien n’a été enregistré ; réessayez.' },
  'invalid-unnamed': { tone: 'danger', title: 'Paramètres refusés', text: 'Vérifiez les champs avant de réessayer. Rien n’a été enregistré.' },
  failed: { tone: 'warning', title: 'Enregistrement non confirmé', text: 'Résultat inconnu : rechargez la page pour voir ce qui est enregistré avant de réessayer.' },
}
