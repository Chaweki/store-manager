// The English interface text (dialogs), keyed by the French message, the source language of the interface.
// Same keys as ../ar/dialogs.ts; {n|one|other} picks a word by whether the count {n} is 1 (translate.ts).

export const DIALOGS_EN: Readonly<Record<string, string>> = {
  "Lisez-le avant d’approuver": "Read it before approving",
  "Lisez-le avant d’activer": "Read it before activating",
  "Connexion refusée. Saisissez à nouveau votre mot de passe.": "Sign-in refused. Enter your password again.",
  "Mot de passe refusé. Saisissez-le à nouveau.": "Password refused. Enter it again.",
  "Rien n’a été approuvé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.": "Nothing was approved. Check your password, then try again. After 5 attempts, the account is locked for 15 minutes.",
  "Rien n’a été activé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.": "Nothing was activated. Check your password, then try again. After 5 attempts, the account is locked for 15 minutes.",
  "Votre session a pris fin : rien n’a été approuvé. Reconnectez-vous, puis recommencez.": "Your session has ended: nothing was approved. Sign in again, then start over.",
  "Votre session a pris fin : rien n’a été activé. Reconnectez-vous, puis recommencez.": "Your session has ended: nothing was activated. Sign in again, then start over.",
  "Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul": "I confirm the tax mode, the tax rate and the stated jurisdiction for this calculation",
  "Saisissez un code pays ISO de deux lettres majuscules, par exemple AE.": "Enter a two-letter uppercase ISO country code, for example AE.",
  "Cochez la confirmation du mode de taxe, du taux de taxe et de la juridiction déclarée.": "Check the box confirming the tax mode, the tax rate and the stated jurisdiction.",
}
