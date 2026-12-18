import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { LOCK_TIME_SECONDS, MAX_LOGIN_ATTEMPTS, MIN_PASSWORD_LENGTH, SESSION_LIFETIME_SECONDS } from '@/cms/native-auth'
import { readStoreCurrency, readStoreSettings, type NativeStoreSettings } from '@/cms/native-reads'
import { ownerSession } from '@/cms/session'
import { AccountSecurity } from '@/components/manager/AccountSecurity'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { PreferencesSettings } from '@/components/manager/LanguageControls'
import { StoreSettingsForm } from '@/components/manager/StoreSettingsForm'
import { Alert } from '@/components/manager/v2/Feedback'
import { store } from '@/data/store'
import { scenes } from '@/data/scenes'
import { installationModes } from '@/components/manager/installation-modes'
import { isCurrencyCode } from '@/domain/currency'
import { Content } from '@/components/manager/i18n/Content'
import { T } from '@/components/manager/i18n/T'
import { getTs, requestLanguage } from '@/components/manager/i18n/server'

export const dynamic = 'force-dynamic'
const sections = [
  ['boutique', 'Boutique'],
  ['identite', 'Identité visuelle'],
  ['region', 'Langues, région et devise'],
  ['compte', 'Compte et sécurité'],
  ['installation', 'Installation'],
] as const

/**
 * Content is store data, shown as entered and never translated: true for a name or a label (in the interface's
 * language when the store has it), 'code' for an identifier (« fr », « Europe/Paris », « EUR », « owner »), isolated
 * left to right without a language.
 */
type Row = { label: string; value: string; source: string; content?: true | 'code' }

/** The source of the values the owner saves in « Boutique ». */
const SAVED_SETTINGS = 'Paramètres de la boutique'

/** A panel's rows: each value with its source. */
function Rows({ rows }: { rows: readonly Row[] }) {
  return <dl>{rows.map((row) => <div className="v2-settings__row" key={row.label}><dt><T>{row.label}</T></dt><dd>{row.content === 'code' ? <bdi dir="ltr">{row.value}</bdi> : row.content ? <Content>{row.value}</Content> : <bdi><T>{row.value}</T></bdi>}<small><T m={"Source : {0}"} v0={<T>{row.source}</T>} /></small></dd></div>)}</dl>
}

export default async function SettingsPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const ts = await getTs()
  // Store texts that the store has in Arabic (scene titles) follow the interface's language.
  const language = await requestLanguage()
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  const parts = (await params).section ?? []
  if (parts.length > 1) notFound()
  const selected = parts[0] ?? 'boutique'
  const section = sections.find(([id]) => id === selected)
  if (!section) notFound()
  let currency: string | null = null
  if (selected === 'region') {
    try {
      // Native read: the store currency (src/cms/native-reads.ts).
      const setting = await readStoreCurrency(session)
      if (isCurrencyCode(setting.currency)) currency = setting.currency
    } catch { /* The page reports this setting as unavailable. */ }
  }
  // The saved name and contacts, for « Boutique » (the form) and « Identité visuelle » (the name).
  // A failed or refused read shows them as unavailable: never store.ts's values in their place.
  let settings: NativeStoreSettings | null = null
  if (selected === 'boutique' || selected === 'identite') {
    try {
      settings = await readStoreSettings(session)
    } catch { /* The page reports the settings as unavailable. */ }
  }
  const modes = installationModes(process.env)
  const rows: Record<string, Row[]> = {
    // The name and the contacts are edited in the form; these stay in the code.
    boutique: [
      { label: 'Langue par défaut', value: store.defaultLocale, source: 'store.ts', content: 'code' },
      { label: 'Fuseau horaire', value: store.timeZone, source: 'store.ts', content: 'code' },
      { label: 'Statut', value: store.isFictional ? 'Boutique fictive · démonstration' : 'Boutique', source: 'store.ts' },
    ],
    identite: [
      settings ? { label: 'Nom de marque', value: settings.nameFr, source: SAVED_SETTINGS, content: true } : { label: 'Nom de marque', value: 'Indisponible', source: SAVED_SETTINGS },
      { label: 'Typographie latine claire', value: `${store.typography.latin.light.display} / ${store.typography.latin.light.text}`, source: 'store.ts', content: true },
      { label: 'Typographie latine sombre', value: `${store.typography.latin.dark.display} / ${store.typography.latin.dark.text}`, source: 'store.ts', content: true },
    ],
    region: [
      { label: 'Langue par défaut', value: store.defaultLocale, source: 'store.ts', content: 'code' },
      { label: 'Fuseau horaire', value: store.timeZone, source: 'store.ts', content: 'code' },
      { label: 'Devise de la boutique', value: currency ?? 'Indisponible', source: 'Configuration de la devise' },
    ],
    compte: [
      { label: 'Rôle', value: session.user.role, source: 'Session propriétaire', content: 'code' },
      // The native authentication policy (src/server/auth/policy.ts) that sign-in enforces; the same numbers
      // the removed Payload Users collection configured.
      { label: 'Durée de session', value: `${SESSION_LIFETIME_SECONDS / 3600} h`, source: 'policy.ts' },
      { label: 'Tentatives de connexion', value: String(MAX_LOGIN_ATTEMPTS), source: 'policy.ts' },
      { label: 'Durée de verrouillage', value: `${LOCK_TIME_SECONDS / 60} min`, source: 'policy.ts' },
      // The rule the password change enforces.
      { label: 'Longueur minimale du mot de passe', value: `${MIN_PASSWORD_LENGTH} caractères`, source: 'policy.ts' },
    ],
    installation: [
      { label: 'Catalogue public', value: modes.catalog, source: 'Configuration du serveur' },
      { label: 'Source du catalogue', value: modes.source, source: 'Configuration du serveur' },
      { label: 'Stockage des photos', value: modes.storage, source: 'Configuration du serveur' },
    ],
  }
  // « Boutique » has its own form (below); every other section is one read-only panel.
  const groups = selected === 'boutique' ? [] : [{ title: section[1], rows: rows[selected] }]
  return <ManagerShell section="settings" listPage breadcrumbs={[{ label: 'Boutique' }, { label: 'Paramètres' }, { label: section[1] }]}>
    <div className={`v2-list v2-settings ${parts.length === 0 ? 'v2-settings--index' : 'v2-settings--detail'}`}>
      <div className="v2-list__head"><div className="v2-list__titles"><h1 className="v2-list__title"><T>Paramètres</T></h1><p><T>Consultez les réglages actuels de votre boutique.</T></p></div></div>
      <div className="v2-settings__body">
        <nav aria-label={ts('Sections des paramètres')}><ul className="v2-settings__nav">{sections.map(([id, label]) => <li key={id}><Link href={`/manager/settings/${id}`} aria-current={selected === id && parts.length > 0 ? 'page' : undefined}><T>{label}</T><span className="v2-glyph v2-mirror" aria-hidden="true">›</span></Link></li>)}</ul></nav>
        <div className="v2-settings__content">
          <Link className="v2-settings__back" href="/manager/settings"><T m={"{0} Toutes les sections"} v0={<span className="v2-glyph v2-mirror" aria-hidden="true">←</span>} /></Link>
          {selected === 'boutique'
            // The name and the contacts are saved here; the rest of the section stays read-only.
            ? <p className="v2-settings__notice"><T m={"{0}{1}Le nom et les coordonnées de la boutique se modifient ci-dessous et s’enregistrent avec « Enregistrer ». La langue par défaut, le fuseau horaire et le statut restent définis dans le code."} v0={<strong><T>Nom et coordonnées modifiables</T></strong>} v1={<br />} /></p>
            : selected === 'compte'
            // The password and the other sessions are managed here, with the language and appearance of this browser;
            // the rest stays read-only.
            ? <p className="v2-settings__notice"><T m={"{0}{1}Ces réglages sont affichés pour consultation. La langue, l’apparence, votre mot de passe et vos autres sessions se gèrent ci-dessous."} v0={<strong><T>Lecture seule, sauf la langue, l’apparence, le mot de passe et les sessions</T></strong>} v1={<br />} /></p>
            : <p className="v2-settings__notice"><T m={"{0}{1}Ces réglages sont affichés pour consultation. Aucune modification ne peut être enregistrée ici."} v0={<strong><T>Lecture seule</T></strong>} v1={<br />} /></p>}
          {selected === 'compte' && <PreferencesSettings />}
          {selected === 'boutique' && (settings
            // Keyed by the revision: a page read after another save starts from the values it read.
            ? <StoreSettingsForm key={settings.revision} initial={settings} identityRows={<Rows rows={rows.boutique} />} />
            : <>
              {/* The settings could not be read; nothing is editable, nothing was changed. */}
              <Alert tone="danger" live="off" title="Paramètres indisponibles"><T>Impossible de lire les paramètres. Rien n’a été modifié ; réessayez.</T></Alert>
              <section className="v2-settings__panel"><h2><T>Identité</T></h2><Rows rows={rows.boutique} /></section>
            </>)}
          {groups.map((group) => <section className="v2-settings__panel" key={group.title}><h2><T>{group.title}</T></h2>
            {selected === 'identite' && <div className="v2-settings__wordmark"><span>{settings ? <Content>{settings.nameFr}</Content> : <T>Indisponible</T>}</span><small><T>Source : paramètres de la boutique · nom de marque</T></small></div>}
            <Rows rows={group.rows} />
            {selected === 'identite' && <div className="v2-settings__palette"><h3><T>Palette claire des scènes</T></h3><ul>{scenes.map((scene) => <li key={scene.id}><span className="v2-settings__swatch" style={{ backgroundColor: scene.palette.light.swatch }} aria-hidden="true" /><span><Content>{language === 'ar' ? scene.title.ar : scene.title.fr}</Content><br /><small><T m={"{0}{1}Source : scenes.ts · palette claire"} v0={scene.palette.light.swatch} v1={<br />} /></small></span></li>)}</ul></div>}
            {selected === 'region' && <div className="v2-settings__languages"><h3><T>État de traduction</T></h3><table><thead><tr><th scope="col"><T>Langue</T></th><th scope="col"><T>État</T></th></tr></thead><tbody>{Object.entries(store.translationStatus).map(([locale, status]) => <tr key={locale}><th scope="row"><T>{locale.toUpperCase()}</T></th><td><T>{status}</T><small><T>Source : store.ts · état de traduction</T></small></td></tr>)}</tbody></table></div>}
          </section>)}
          {selected === 'compte' && <AccountSecurity minLength={MIN_PASSWORD_LENGTH} />}
        </div>
      </div>
    </div>
  </ManagerShell>
}
