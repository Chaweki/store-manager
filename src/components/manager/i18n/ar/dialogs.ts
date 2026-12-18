// The Arabic of the texts the approval and activation dialogs of engine v2 add, keyed by the French message.
// Provisional, shown « non relu » until a qualified Arabic reviewer has checked it. null: no Arabic yet.
// Above the statement, which stays in French (the server records its exact French text), the Arabic says that the
// French text is the one recorded; under a refused password, the dialog's inline error.

export const DIALOGS_AR: Readonly<Record<string, string | null>> = {
  // ---- Above the statement, in the approval and activation dialogs
  "Lisez-le avant d’approuver": "يُسجَّل هذا النص بالفرنسية، وهو النص المعتمد. اقرأه قبل الاعتماد.",
  "Lisez-le avant d’activer": "يُسجَّل هذا النص بالفرنسية، وهو النص المعتمد. اقرأه قبل التفعيل.",
  // ---- Under the password, after a refused sign-in
  "Connexion refusée. Saisissez à nouveau votre mot de passe.": "رُفض الدخول. أعِد إدخال كلمة المرور.",
  // ---- The refusals the re-authentication identifies (reauth-refusal.ts)
  "Mot de passe refusé. Saisissez-le à nouveau.": "كلمة المرور مرفوضة. أعِد إدخالها.",
  "Rien n’a été approuvé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.": "لم يُعتمد شيء. تحقّق من كلمة مرورك ثم أعد المحاولة. بعد 5 محاولات يُقفل الحساب 15 دقيقة.",
  "Rien n’a été activé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.": "لم يُفعَّل شيء. تحقّق من كلمة مرورك ثم أعد المحاولة. بعد 5 محاولات يُقفل الحساب 15 دقيقة.",
  "Votre session a pris fin : rien n’a été approuvé. Reconnectez-vous, puis recommencez.": "انتهت جلستك: لم يُعتمد شيء. سجّل الدخول من جديد ثم أعد المحاولة.",
  "Votre session a pris fin : rien n’a été activé. Reconnectez-vous, puis recommencez.": "انتهت جلستك: لم يُفعَّل شيء. سجّل الدخول من جديد ثم أعد المحاولة.",
  // ---- The tax confirmation: shown only, never sent or hashed
  "Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul": "أؤكد نمط الضريبة ونسبتها والولاية القضائية المصرّح بها لهذا الحساب",
  // ---- The approval dialog's field messages
  "Saisissez un code pays ISO de deux lettres majuscules, par exemple AE.": "أدخل رمز دولة ISO من حرفين لاتينيين كبيرين، مثل AE.",
  "Cochez la confirmation du mode de taxe, du taux de taxe et de la juridiction déclarée.": "حدّد خانة تأكيد نمط الضريبة ونسبتها والولاية القضائية المصرّح بها.",
}
