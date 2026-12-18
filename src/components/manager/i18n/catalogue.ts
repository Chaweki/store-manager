// The Manager's interface messages, French → Arabic. Every message the source shows is a
// key here (catalogue.test.ts checks it); null means no Arabic yet. Translations are provisional, « non relu ».

import { AFFECTED_AR } from './ar/affected'
import { BUILT_AR } from './ar/built'
import { CALCULATED_AR } from './ar/calculated'
import { DIALOGS_AR } from './ar/dialogs'
import { EDITOR_AR } from './ar/editor'
import { PRICING_AR } from './ar/pricing'
import { PRICES_AR } from './ar/prices'
import { REFERENCE_AR } from './ar/reference'
import { SHELL_AR } from './ar/shell'
import { STORE_SETTINGS_AR } from './ar/store-settings'
import { SUPPLEMENT_AR } from './ar/supplement'

export { BUILT_AR }

export const MESSAGES_AR: Readonly<Record<string, string | null>> = { ...SHELL_AR, ...EDITOR_AR, ...PRICING_AR, ...CALCULATED_AR, ...STORE_SETTINGS_AR, ...BUILT_AR, ...AFFECTED_AR, ...REFERENCE_AR, ...PRICES_AR, ...DIALOGS_AR, ...SUPPLEMENT_AR }

/**
 * Placeholders the Arabic leaves out on purpose: French plural endings ("s") passed as values, which Arabic does not
 * build that way. Any other placeholder must appear in the Arabic (catalogue.test.ts).
 */
export const PLURAL_ENDINGS: Readonly<Record<string, readonly number[]>> = {
  "({0} élément{1} à compléter pour publier)": [1],
  "{0} · {1} publié{2}": [2],
  "{0} bijou{1}": [1],
  // The homepage editor.
  "{0} bijou{1} · Nouveautés, automatiquement": [1],
  "{0} bijou{1} · choisis par vous": [1],
  "Français ✓ · arabe : {0} texte{1} à traduire": [1],
  "{0} section{1} visible{2} · {3} masquée{4}": [1, 2, 4],
  "{0} changement{1} par rapport à la page publiée.": [1],
  "{0} bijou{1} ajouté{2} à la vitrine.": [1, 2],
  "{0} bijou{1} sélectionné{2} · La vitrine passera à {3} bijoux sur {4}.": [1, 2],
  "Ajouter {0} bijou{1}": [1],
  "{0} bijou{1} · {2} au minimum, {3} au maximum. Glissez la poignée, ou ouvrez le menu du bijou (aussi au clavier : Alt + ↑/↓ sur une ligne).": [1],
  "Ajoutez encore {0} bijou{1} publié{2}. La vitrine compte au moins 3 bijoux. Votre brouillon reste enregistré.": [1, 2],
  "La boutique ne montre que {0} bijou{1} publié{2}. La vitrine en demande au moins 3 pour être publiée.": [1, 2],
  // The homepage builder.
  "Cette version montre {0} bijou{1} que la boutique ne montre plus. Restaurée, elle les signalera : remplacez-les avant de publier.": [1],
  "{0} bijou{1} en vitrine (Nouveautés, automatiquement)": [1],
  "{0} bijou{1} en vitrine (choisis par vous)": [1],
  // Collections on the homepage.
  "{0} bijou{1} en vitrine (une collection)": [1],
  "{0} bijou{1} · une collection": [1],
  "{0} · {1} bijou{2}": [2],
  "{0} · {1} bijou{2} publié{3}": [2, 3],
  "La collection ne montre que {0} bijou{1} publié{2}. La section en demande au moins 4 pour être affichée.": [1, 2],
  "La collection ne montre que {0} bijou{1} publié{2}. La vitrine en demande au moins 3 pour être publiée.": [1, 2],
  "{0} bijou{1} en vitrine · scènes de la boutique": [1],
  "{0} bijou{1} publié{2} sur {3}": [1, 2],
  "{0} section{1} sur {2} au maximum.": [1],
  "Ajoutez encore {0} bijou{1} publié{2}. La section compte au moins {3} bijoux. Votre brouillon reste enregistré.": [1, 2],
  "{0} bijou{1} ajouté{2} à la sélection.": [1, 2],
  "{0} bijou{1} sélectionné{2} · La sélection passera à {3} bijoux sur {4}.": [1, 2],
  "et {0} autre{1}": [1],
  "Texte{1} arabe{1} à ajouter : {0} · en attendant, la boutique en arabe garde le texte d’origine": [1],
  "Texte{1} arabe{1} à revoir : {0} · le français a changé depuis": [1],
  "Texte{1} arabe{1} écrit{1} ici : {0} · une relecture par un locuteur natif est conseillée": [1],
  "{0} choisi{1}": [1],
  "{0} collection{1} · {2} classé{3}": [1, 3],
  "{0} décimale{1} au maximum": [1],
  "{0} photo{1} · bibliothèque privée": [1],
  "{0} photo{1} ajoutée{2}.": [1, 2],
  "{0} photo{1} disponible{2}": [1, 2],
  "{0} publié{1} · {2} brouillon{3} · {4} à compléter": [1, 3],
  "{0} résultat{1}": [1],
  "{0}, dont {1} publié{2}": [2],
  "Choisissez jusqu’à {0} photo{1}. Les photos déjà utilisées par un autre bijou ne sont pas proposées.": [1],
  "Utilisée par {0} bijou{1}": [1],
}
