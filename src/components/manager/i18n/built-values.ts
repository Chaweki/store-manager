// Phrases the code puts inside a built sentence as a value: « Examen de la façon enregistré pour la révision 3. Rechargez
// la page pour voir l’évaluation à jour. » A value read back from a built text is translated only when it is a built
// text itself or one of these catalogued phrases, so a name or a reference is never mistaken for interface text.

export const BUILT_VALUE_MESSAGES: readonly string[] = [
  // The making charge as the subject of a review (CalculatedPriceReadinessV2.tsx reviewTarget).
  'la façon', 'de la façon',
  // Hints added after a status outside the editor, where nothing refreshes the section.
  'Rechargez la page pour voir l’évaluation à jour.', 'Rechargez la page pour voir l’approbation.',
  // Added after the next step of a check that cannot record a decision (readiness-text.ts NOT_RECORDABLE).
  'Aucune décision ne peut être enregistrée pour ce calcul tant que les points techniques ci-dessus ne sont pas levés.',
]
