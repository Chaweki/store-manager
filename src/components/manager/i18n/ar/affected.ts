// The Arabic of the affected texts, keyed by the French message. Provisional, shown « non relu » until a qualified
// Arabic reviewer has checked it. null: no Arabic yet.

export const AFFECTED_AR: Readonly<Record<string, string | null>> = {
  // AffectedList (pricing/AffectedList.tsx; terms: السعر, سعر الذهب, سعر الصرف; « Réessayer » is in shell.ts).
  "Prix approuvés concernés": "الأسعار المعتمدة المعنية",
  "Recherche des prix approuvés concernés…": "جارٍ البحث عن الأسعار المعتمدة المعنية…",
  "1 prix approuvé concerné": "سعر معتمد واحد معني",
  "{0} prix approuvés concernés": "الأسعار المعتمدة المعنية: {0}",
  "Approuvé à {0} · pas encore actif": "معتمد بـ {0} · غير مفعّل بعد",
  "deviendra périmée": "سينتهي سريانه",
  "+ 1 autre prix approuvé concerné": "+ سعر معتمد آخر معني",
  "+ {0} autres prix approuvés concernés": "+ {0} أسعار معتمدة أخرى معنية",
  "Afficher les {0}": "عرض الكل ({0})",
  "Réduire la liste": "تصغير القائمة",
  "Et {0} autres, à retrouver dans Prix.": "و{0} أخرى تجدها في صفحة « السعر ».",
  "La liste des prix concernés n’a pas pu être chargée": "تعذّر تحميل قائمة الأسعار المعنية",
  "Vous pouvez quand même enregistrer : le changement ne dépend pas de cette liste. Les prix concernés seront signalés dans Prix, chacun avec la marche à suivre.": "يمكنك الحفظ رغم ذلك: لا يتوقف التغيير على هذه القائمة. ستظهر الأسعار المعنية في صفحة « السعر »، ولكل منها الخطوة التالية.",
  "Aucun prix approuvé n’utilise ce cours : aucune approbation ne deviendra périmée.": "لا يستخدم أي سعر معتمد سعر الذهب هذا: لن ينتهي سريان أي اعتماد.",
  "Aucun prix approuvé n’utilise ce taux : aucune approbation ne deviendra périmée.": "لا يستخدم أي سعر معتمد سعر الصرف هذا: لن ينتهي سريان أي اعتماد.",
  "Aucun prix approuvé n’utilise cette source : aucune approbation ne deviendra périmée.": "لا يستخدم أي سعر معتمد هذا المصدر: لن ينتهي سريان أي اعتماد.",
  "Aucun prix approuvé ne dépend de ce changement d’arrondi : aucune approbation ne deviendra périmée.": "لا يتوقف أي سعر معتمد على هذا التغيير في التقريب: لن ينتهي سريان أي اعتماد.",
  "Aucun prix approuvé pas encore actif ne l’utilise.": "لا يستخدمه أي سعر معتمد غير مفعّل بعد.",
}
