// The calculated-price readiness section's fixed texts: levels, outcomes, check labels, review states and the reasons
// a live approval is stale. Shared by the readiness section, the stale-approval notice and their tests.
import type { ApprovalStaleReason } from '../calculated-price-approval-contract'
import type { OverlapReviewState, ReadinessCheck, ReadinessLevel, ReadinessOutcome } from '../calculated-price-readiness'
import type { IconName } from '../v2/Icon'

export const levelText: Record<ReadinessLevel, { title: string; icon: IconName }> = {
  blocked: { title: 'Bloqué pour l’approbation', icon: 'lock-simple' },
  owner_decision: { title: 'Décision du propriétaire requise', icon: 'user-circle' },
  ready_for_approval: { title: 'Prêt pour l’approbation', icon: 'check-circle' },
}

export const outcomeText: Record<ReadinessOutcome, { label: string; icon: IconName }> = {
  satisfied: { label: 'Vérifié', icon: 'check-circle' },
  recorded: { label: 'Décision enregistrée', icon: 'pencil-simple' },
  warning: { label: 'Avertissement', icon: 'warning' },
  owner_decision: { label: 'Décision du propriétaire', icon: 'user-circle' },
  blocked: { label: 'Bloquant', icon: 'lock-simple' },
}

export const checkLabels: Record<ReadinessCheck['id'], string> = {
  calculation_valid: 'Validité du calcul',
  server_reproduction: 'Reproduction par le serveur',
  current_revision: 'Révision du brouillon',
  quote_current: 'Cours de l’or',
  store_currency: 'Devise de la boutique',
  selling_price: 'Prix de vente',
  making_overlap: 'Chevauchement avec la façon',
  valuation_basis: 'Base de valorisation',
  tax_confirmation: 'Confirmation fiscale',
  tax_validation: 'Validation fiscale',
}

export const reviewStateText: Record<OverlapReviewState, string> = {
  not_reviewed: 'Non examiné',
  resolved: 'Examiné · résolu',
  unresolved: 'Examiné · non résolu',
  correction_required: 'Examiné · correction requise',
  inconsistent: 'Examiné · incohérent',
}

export const reviewStateNote: Partial<Record<OverlapReviewState, string>> = {
  unresolved: 'Le contenu de la façon est inconnu : l’approbation reste bloquée tant qu’il n’est pas déclaré.',
  correction_required: 'Ce frais est compté deux fois, entièrement ou en partie. Seule une nouvelle révision du calcul qui le corrige peut lever ce point ; rien n’est corrigé automatiquement.',
  inconsistent: 'Cette décision contredit la déclaration de la façon pour cette révision : examinez à nouveau la façon ou ce frais.',
}

/** Why a live approval is stale, in plain words for the store owner. */
export const staleText: Record<ApprovalStaleReason, string> = {
  draft_replaced: 'le brouillon a été remplacé par une nouvelle révision',
  not_reproduced: 'le serveur ne reproduit plus ce calcul',
  quote_changed: 'le cours de l’or lié a été remplacé',
  reviews_changed: 'un examen de chevauchement a changé',
  acknowledgement_changed: 'l’accusé de réception du prix sous la base ne s’applique plus',
  selling_price_changed: 'le prix de vente ou la publication du bijou a changé',
  store_currency: 'la monnaie de vente de la boutique a changé',
  statement_changed: 'l’énoncé de l’approbation ne correspond plus à l’énoncé en vigueur',
}
export const NEW_CALCULATION = 'enregistrer un nouveau calcul ; ce brouillon ne peut pas être approuvé.'
export const NOT_RECORDABLE = 'Aucune décision ne peut être enregistrée pour ce calcul tant que les points techniques ci-dessus ne sont pas levés.'
