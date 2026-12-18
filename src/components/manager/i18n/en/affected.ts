// The English interface text (affected), keyed by the French message, the source language of the interface.
// Same keys as ../ar/affected.ts; {n|one|other} picks a word by whether the count {n} is 1 (translate.ts).

export const AFFECTED_EN: Readonly<Record<string, string>> = {
  "Prix approuvés concernés": "Affected approved prices",
  "Recherche des prix approuvés concernés…": "Searching for affected approved prices…",
  "1 prix approuvé concerné": "1 affected approved price",
  "{0} prix approuvés concernés": "{0} affected approved prices",
  "Approuvé à {0} · pas encore actif": "Approved at {0} · not active yet",
  "deviendra périmée": "will become stale",
  "+ 1 autre prix approuvé concerné": "+ 1 other affected approved price",
  "+ {0} autres prix approuvés concernés": "+ {0} other affected approved prices",
  "Afficher les {0}": "Show all {0}",
  "Réduire la liste": "Collapse the list",
  "Et {0} autres, à retrouver dans Prix.": "And {0} more, which you can find in Prices.",
  "La liste des prix concernés n’a pas pu être chargée": "The list of affected prices couldn’t be loaded",
  "Vous pouvez quand même enregistrer : le changement ne dépend pas de cette liste. Les prix concernés seront signalés dans Prix, chacun avec la marche à suivre.": "You can still save: the change doesn’t depend on this list. The affected prices will be flagged in Prices, each with the steps to follow.",
  "Aucun prix approuvé n’utilise ce cours : aucune approbation ne deviendra périmée.": "No approved price uses this gold rate: no approval will become stale.",
  "Aucun prix approuvé n’utilise ce taux : aucune approbation ne deviendra périmée.": "No approved price uses this rate: no approval will become stale.",
  "Aucun prix approuvé n’utilise cette source : aucune approbation ne deviendra périmée.": "No approved price uses this source: no approval will become stale.",
  "Aucun prix approuvé ne dépend de ce changement d’arrondi : aucune approbation ne deviendra périmée.": "No approved price depends on this rounding change: no approval will become stale.",
  "Aucun prix approuvé pas encore actif ne l’utilise.": "No approved price that isn’t active yet uses it.",
}
