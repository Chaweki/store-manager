// Interface texts the code builds from data (labels in maps, step states, settings rows, sources), which reach <T> or
// ts() as values and so cannot be read from the JSX. They are catalogued like any other message; the extraction
// (extract-messages.ts) adds them to the messages it reads from the source. A text missing here shows in French, marked
// and isolated.

import { BUILT_VALUE_MESSAGES } from './built-values'

export const DYNAMIC_MESSAGES: readonly string[] = [
  // Phrases put inside built sentences as values (built-values.ts).
  ...BUILT_VALUE_MESSAGES,
  // Theme (ThemeControls.tsx): the labels, the default item and the menu's name.
  'Clair', 'Sombre', 'Système', 'Système · par défaut', 'Apparence : Clair', 'Apparence : Sombre', 'Apparence : Système',
  // Settings (settings/[[...section]]/page.tsx): sections, groups, sources and values.
  'Identité visuelle', 'Langues, région et devise', 'Compte et sécurité', 'Installation', 'Identité',
  'Session propriétaire', 'Configuration de la devise', 'Configuration du serveur', 'Boutique fictive · démonstration', 'Indisponible',
  // The source of the saved store settings (settings page).
  'Paramètres de la boutique',
  // Installation modes (installation-modes.ts).
  'Activé', 'Désactivé', 'Désactivé (par défaut)', 'Désactivé · valeur non reconnue', 'Données de démonstration', 'CMS (par défaut)',
  'Valeur non reconnue · repli CMS', 'Local', 'Non configuré', 'Valeur non reconnue',
  // Product editor (ProductEditor.tsx, ProductReviewStep.tsx): step states and the checklist's steps.
  'En cours', 'À faire', 'Étape Photos', 'Étape Détails', 'Étape Prix', 'Étape Vérification',
  'Photo principale et descriptions FR · AR', 'Nom en français et en arabe', 'Description en français et en arabe',
  // Readiness checks (v2/Feedback.tsx) and language names of the FR/AR tags (v2/Badge.tsx).
  'Rempli', 'Manquant', 'français', 'arabe',
  // Gold titles and labels (gold-quote-view.ts karatLabel, QUOTE_TIME_ZONE_LABEL, STALE_QUOTE_LABEL, a missing rate).
  'Or 18 carats', 'Or 21 carats', 'Or 22 carats', 'Or 24 carats', 'heure de Paris', 'Périmé', 'périmé', 'Jamais',
  // Photo constraints (product-photo.ts photoConstraints).
  'JPEG, PNG ou WebP · 4 Mo max · 400 à 8 000 px de côté',
  // Photo library usage (PhotoLibrary.tsx).
  'En vitrine', 'Bijou publié', 'Retirée', 'Envoi récent', 'Non attachée', 'Suppression inachevée',
  // Preview widths (kept with their translations).
  'Bureau', 'Tablette', 'Mobile',
  // Collection deletion refused (collection-requests.ts deleteBlockedReason).
  'Impossible : des versions enregistrées, sans bijou associé, utilisent encore cette collection. Le gestionnaire ne peut pas la libérer.',
  // Publication statuses and relative days (product-list-format.ts); a product's collection (manager/page.tsx).
  'Publié · modifications en brouillon', 'Aujourd’hui', 'Hier', 'Sans collection', 'Collection indisponible',
  // A product without a name (lib/manager-dashboard.ts, lib/manager-collections.ts, product-detail-view.ts).
  'Bijou sans nom',
  // Publication checklist (src/cms/product-readiness.ts, outside the Manager's folders).
  'Photo principale et alt FR · AR', 'Nom FR · AR', 'Description FR · AR', 'Collection et scène', 'Prix de vente', 'Référence définitive',
  // The calculated-price pages' words given to <T> or ts() as values. A source's kind
  // (pricing-basis.ts PROFILE_KIND_LABELS), a quote's age (gold-quote-view.ts quoteAgeLabel), a stale reason
  // (StaleApprovalNotice.tsx GUIDED_TEXT), and the price on sale and the technical details (Amounts.tsx, readiness).
  'officiel', 'fournisseur', 'marché', 'personnalisé',
  'il y a moins d’un jour', 'il y a 1 jour',
  'le taux de change lié a été remplacé', 'la source de taux liée a été désactivée', 'le palier d’arrondi de la boutique a changé',
  'le cours de l’or lié a été remplacé', 'la méthode de calcul a été mise à jour',
  'illisible', '{0}, {1}', 'aucun', 'n° {0}',
  // The other stale reasons (CalculatedPriceReadiness.tsx staleText), shown through <T> by both engines'
  // pages (the stale list, StaleApprovalNotice.tsx staleReasonText, the refused activation's reasons).
  'le brouillon a été remplacé par une nouvelle révision', 'le serveur ne reproduit plus ce calcul',
  'un examen de chevauchement a changé', 'l’accusé de réception du prix sous la base ne s’applique plus',
  'le prix de vente ou la publication du bijou a changé', 'la monnaie de vente de la boutique a changé',
  'l’énoncé de l’approbation ne correspond plus à l’énoncé en vigueur',
  // The product history's restore answers (src/cms/product-write-answers.ts RESTORE_TEXTS,
  // sent by the restore route) and its own messages (VersionHistory.tsx), and the editor's lost-response message
  // (product-editor-errors.ts), all shown through <T>{message}</T>. dynamic-arabic-messages.test.ts reads them from the code.
  'Version invalide. Rechargez la page.', 'Ce bijou ou cette version est introuvable.',
  'Ce bijou a changé depuis l’ouverture de l’historique. Rechargez avant de restaurer.',
  'La restauration a échoué. Rechargez l’historique et réessayez.', 'Reconnectez-vous pour restaurer une version.',
  'Le gestionnaire est momentanément indisponible. Réessayez.',
  'Trop de modifications en peu de temps. Patientez un instant, puis réessayez.',
  'La restauration n’a pas pu être confirmée. Rechargez avant de réessayer.', 'Requête refusée.',
  'Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.',
  'Réponse non reçue : la restauration n’est pas confirmée. Rechargez avant de réessayer.',
  'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce brouillon a été enregistré. Vérifiez sa dernière version avant de réessayer.',
  // Owner account (account-requests.ts): the password form’s own checks.
  'Saisissez votre mot de passe actuel.', 'Le nouveau mot de passe doit être différent de l’actuel.',
  'La confirmation ne correspond pas au nouveau mot de passe.',
  // Sign-in and sign-out (LoginForm.tsx, LogoutButton.tsx): the address checks and a failed sign-out.
  'Saisissez votre adresse e-mail.', 'Saisissez une adresse e-mail valide.', 'Déconnexion impossible. Réessayez.',
  // Tax modes (calculated-price-approval-contract.ts, CalculatedPriceReadinessV2.tsx), values of the tax sentences.
  'hors taxe', 'taxe comprise',
  // Calculated-price readiness (readiness-text.ts, CalculatedPriceReadinessV2.tsx): a resolution, a note, the making
  // charge’s identity, and a making-charge decision that includes none of the charges.
  'enregistrer un nouveau calcul ; ce brouillon ne peut pas être approuvé.',
  'Aucune décision ne peut être enregistrée pour ce calcul tant que les points techniques ci-dessus ne sont pas levés.',
  'Façon du bijou (aucune identité de frais)',
  'Comprend des services précisés : aucun des frais détaillés de ce calcul',
  // Overlap review and below-basis acknowledgement (CalculatedPriceDecisionActions.tsx): field checks and a refusal.
  'Caractère non admis : retirez les caractères de contrôle (la tabulation et le retour à la ligne restent acceptés).',
  'Choisissez ce que comprend la façon.', 'Choisissez une décision pour ce frais.', '500 caractères au plus.',
  'Indiquez la référence de la pièce justificative.', '2 000 caractères au plus.', 'Indiquez le motif de la décision.',
  'Le serveur a refusé cet accusé de réception : ce calcul n’est pas sous sa base de valorisation, ou ses valeurs diffèrent. Rien n’a été enregistré.',
  // Collection requests (collection-requests.ts): refusals and failures; the server’s refusal is shared with
  // product-publication.ts.
  'Cette collection est introuvable. Revenez à la liste des collections.',
  'Cette collection est introuvable : elle a peut-être été supprimée. Revenez à la liste des collections.',
  'Cette requête n’a pas pu être lue. Rechargez la page, puis réessayez.', 'Saisissez le nom en français.',
  'Saisissez le nom en arabe.', 'Un nom compte 120 caractères au plus.',
  'Minuscules, chiffres et tirets seulement, 120 caractères au plus, par ex. heritage.',
  'L’identifiant d’une collection ne change pas après sa création.',
  'Cet identifiant est déjà utilisé. Choisissez-en un autre.',
  'Des bijoux utilisent cette collection, brouillons et versions enregistrées compris. Elle sera libérée une fois ces bijoux supprimés ; seul un brouillon jamais publié peut l’être.',
  'Choisissez au moins un bijou.', 'Choisissez 100 bijoux au plus à la fois.',
  'Un des bijoux choisis n’existe plus. Rechargez la page, puis réessayez.',
  'Rien n’a été déplacé : un bijou publié a des modifications en attente. Les déplacer publierait un texte non approuvé. Publiez ou révisez d’abord ces modifications.',
  'Rien n’a été déplacé : un bijou publié ne peut pas rejoindre une collection en brouillon. Publiez d’abord la collection.',
  'La collection n’a pas été enregistrée. Réessayez dans un instant.',
  'La collection n’a pas été supprimée. Réessayez dans un instant.',
  'Les modifications de collections ne sont pas encore activées : rien n’a été enregistré.',
  'La suppression des collections n’est pas encore activée : rien n’a été supprimé.',
  'Aucun bijou n’a été déplacé. Réessayez dans un instant.',
  'Un des bijoux a changé entre-temps. Rien n’a été déplacé : rechargez la page, puis réessayez.',
  'La réponse du serveur n’a pas été reçue ou n’est pas lisible : impossible de confirmer si ce changement a été appliqué. Ce qui est affiché est le dernier état connu. Rechargez la page avant de réessayer.',
  'Le serveur a refusé ce changement. Rechargez la page, puis réessayez.',
  // Collection page (CollectionDetail.tsx): why a product cannot move here, and the title of a refused move.
  'Modifications en attente : publiez-les ou révisez-les avant de déplacer ce bijou.',
  'Publié : publiez d’abord cette collection pour l’y déplacer.', 'Déplacement impossible',
  // Photo library (PhotoLibrary.tsx): upload and reload failures.
  'L’envoi a échoué. Réessayez.', 'Impossible de recharger la photothèque. Actualisez la page.',
  'Impossible de recharger la photothèque.',
  // Product editor (product-editor-create.ts, product-editor-model.ts, ProductEditor.tsx): field checks and the
  // actions after a conflict.
  'Saisissez au moins un nom ou une description avant le premier enregistrement : le bijou est créé à partir de ses textes.',
  'Saisissez le prix de vente.', 'Saisissez un prix supérieur à zéro.', 'Deux décimales au plus, par ex. 2 900,00.',
  'Huit chiffres avant la virgule au plus.', 'Saisissez une référence, par ex. bague-etoile.',
  'Décrivez cette photo en français : le texte est lu par les lecteurs d’écran.',
  'Décrivez cette photo en arabe : le texte est lu par les lecteurs d’écran.',
  'Saisissez le nom en français : il est publié avec le nom arabe.', 'Saisissez la description en français.',
  'Saisissez le nom en arabe : il est publié avec le nom français.', 'Saisissez la description en arabe.',
  'Ajoutez la photo du bijou : elle est requise pour publier.', 'Recharger la dernière version',
  'Ouvrir la dernière version dans un nouvel onglet',
  // Editor photos (product-photo-list.ts, product-photo-upload.ts, product-photo.ts, useProductPhotos.ts): states
  // and refusals.
  'Envoi des photos en cours. Réessayez dans un instant.', 'Envoi interrompu. Vérifiez la connexion, puis réessayez.',
  'Ce fichier est vide.', 'Cette image est illisible ou endommagée. Choisissez un autre fichier.',
  'Sélection ajoutée. Enregistrez le bijou pour confirmer les photos.',
  // Publication (product-publication.ts): refusals, reminders and dialog texts; the hide text joined with its
  // pending-draft note, as ProductPublicationActions.tsx shows them together.
  'Ajoutez le nom en français pour publier ce bijou.', 'Ajoutez la description en français pour publier ce bijou.',
  'Ajoutez le nom en arabe pour publier ce bijou.', 'Ajoutez la description en arabe pour publier ce bijou.',
  'Ajoutez une collection, une scène, une photo et un prix pour publier ce bijou.',
  'La collection, la scène ou la photo n’est plus disponible ou est incomplète. Vérifiez ce bijou, puis réessayez.',
  'Choisissez une référence définitive pour publier ce bijou.',
  'Un prix calculé ne se choisit pas dans l’éditeur : il s’active depuis la page Prix calculé, après approbation.',
  'Textes français et arabe publiés ensemble', 'Réversible : « Masquer » le repasse en brouillon',
  'Ce brouillon n’a jamais été publié. Il sera supprimé définitivement. Ses photos restent conservées en privé, dans la photothèque.',
  'Le bijou disparaîtra de la vitrine et repassera en brouillon. Ses textes, photos et prix sont conservés ; vous pourrez le republier.',
  'Ses modifications en brouillon sont conservées : c’est cette version que vous republierez.',
  'Le bijou disparaîtra de la vitrine et repassera en brouillon. Ses textes, photos et prix sont conservés ; vous pourrez le republier. Ses modifications en brouillon sont conservées : c’est cette version que vous republierez.',
  // Saved-draft toast (ProductSavedToast.tsx).
  'Brouillon enregistré. La vitrine ne change pas avant la publication.',
  // Store currency (StoreCurrencySettings.tsx): the results of a change.
  'Devise enregistrée.',
  'Changement refusé : des prix ou leurs versions conservées existent. Aucun prix n’a été converti.',
  'Changement non confirmé. Rechargez la page avant de réessayer.',
  // Draft creation (useDraftCreation.ts): browser storage, the receipt check and the lock.
  'Le stockage du navigateur est indisponible. La création est désactivée pour éviter un doublon.',
  'Ancienne demande sans reçu : son résultat reste incertain. Vérifiez manuellement avant de l’abandonner.',
  'Vérification du reçu…', 'Reçu confirmé pour cette demande.',
  'Aucun reçu trouvé pour le moment. La demande peut encore aboutir. Pour réessayer avec la même clé, gardez exactement la même référence et les mêmes textes, puis enregistrez.',
  'Vérification indisponible. La demande peut encore aboutir.',
  'La création est indisponible. Vérifiez le stockage du navigateur avant de réessayer.',
  'La référence doit correspondre exactement à celle de la demande initiale. Corrigez-la et réessayez.',
  'La demande a été refusée. Vérifiez les champs et le reçu ; la demande initiale reste en attente.',
  'Impossible de préparer l’enregistrement. Vérifiez les champs et votre connexion.',
  'Blocage levé à votre demande. Le résultat précédent reste incertain.',
  'Impossible de lever le blocage. Vérifiez à nouveau le catalogue.',
]
