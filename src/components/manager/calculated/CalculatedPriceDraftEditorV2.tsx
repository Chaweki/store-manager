'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react'

import { CALCULATED_PRICING_CURRENCY } from '@/domain/calculated-pricing'
import { evidenceOfV2, parseSignedRationalText, previewOfV2 } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { fromScaled, parseScaledDecimal } from '@/domain/exact-rational'
import { GOLD_QUOTE_KARATS, goldQuoteFreshness, isKarat, type Karat } from '@/domain/gold-quote'
import type { CalculatedDraftHistoryEntry, CalculatedDraftRecordV2 } from '@/server/modules/calculated-prices/any-engine'
import {
  chargeCategories,
  chargeCategoryLabels,
  draftRevisionLabel,
  emptyCharge,
  emptyDraftForm,
  fieldId,
  taxModeLabels,
  type ChargeForm,
  type DraftErrors,
  type DraftForm,
} from '../calculated-price-draft-view'
import { karatLabel, quoteAgeLabel } from '../gold-quote-view'
import { Content } from '../i18n/Content'
import type { ManagerLanguage } from '../language'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { ReadinessActionsProvider, type ReadinessActions } from '../readiness-actions'
import { readTypedDecimal } from '../typed-decimal'
import { readinessAfterDecision, readinessAfterSave } from '../readiness-after-save'
import { useManagerLanguage } from '../useManagerLanguage'
import { useUnsavedChangesGuard } from '../useUnsavedChangesGuard'
import { Badge } from '../v2/Badge'
import { Button, buttonClassName } from '../v2/Button'
import { Choice, ChoiceGroup } from '../v2/Choice'
import { Dialog } from '../v2/Dialog'
import { Alert, type AlertTone } from '../v2/Feedback'
import { MoneyField, SelectField, TextField } from '../v2/Field'
import { Icon } from '../v2/Icon'
import { EmptyState } from '../v2/Layout'
import { Ltr } from '../v2/Ltr'
import { ExactMoney, Money, PerGram, Rate } from './Amounts'
import { breakdownOfDraft, type BreakdownFacts } from './breakdown-facts'
import { DraftBreakdown } from './DraftBreakdown'
import { saveStatusForReadiness, type DraftOutcomeV2, type DraftSubmitterV2 } from './draft-outcome-v2'
import {
  EMPTY_BASIS,
  SAVE_HINTS,
  type SaveBlock,
  draftErrorsFromEngineV2,
  draftRequestV2,
  formFromInputsV2,
  indicativePerGram,
  inputsFromFormV2,
  inputsV2FromV1,
  orderedErrorFieldsV2,
  previewCalculation,
  profileKindLabel,
  resolveBasis,
  saveBlockOf,
  type BasisForm,
  type BasisState,
  type GoldMode,
  type PricingChoices,
  type QuoteOption,
} from './pricing-basis'
import { FIRST_STEP, PriceLifecycle, type LifecycleModel } from './PriceLifecycle'
import { QuoteInstant } from '../QuoteInstant'

// The calculated-price draft of one product, engine v2 (the current multi-currency pricing engine).
//
// The retailer chooses, explicitly and in this order, how the gold is counted (in the selling currency, or in another
// currency converted with a rate), the karat, one active gold quote, and, converted only, one active rate source:
// nothing is chosen in advance (« Rien n’est choisi à l’avance »). The rate is the source's active entry for the
// quote's currency to the selling currency; no other entry, inverse or cross rate is ever used in its place. The store's
// rounding step for the selling currency applies. The preview runs engine v2 in the browser exactly as the server
// repeats it under its locks; « Indicatif » per-gram figures help to compare and are never sent or stored.
// « Enregistrer le calcul » saves one new revision; it changes no price, approves nothing and publishes nothing.
// Engine v1 drafts stay in the history as they were saved; a USD store's v1 draft prefills the fields only.
//
// Layout: the steps of the price (and the stale-approval notice when the approval is stale), then one card per choice
// (the mode, the quote, the rate source, the store's rounding) and « Bijou, façon et taxe », whose reopened values show
// as a summary until « Modifier ces éléments »; beside them the preview, the save button and its note. On a tablet a bar
// keeps the price and the save button at the bottom of the screen. The karat is chosen in the quote card, as the draft
// (not the product) holds it.

/** The anchor of the editor, which the stale-approval notice's primary action opens (StaleApprovalNotice.tsx). */
export const EDITOR_ID = 'calculated-price-editor'

type Message = { readonly tone: AlertTone; readonly title: string; readonly text: string }
type Baseline = { readonly form: DraftForm; readonly basis: BasisForm }

/** A stale approval's notice, rendered by the server: the main column, and what stays in place beside it. */
export type StaleParts = { readonly main: ReactNode; readonly aside: ReactNode }

const UNKNOWN_OUTCOME: Message = { tone: 'danger', title: 'Enregistrement non confirmé', text: 'Rechargez la page pour vérifier le brouillon enregistré avant de réessayer.' }
/** The fields shown in their own cards, not in « Bijou, façon et taxe ». */
const CARD_FIELDS = new Set(['basis', 'karat', 'profile', 'result'])

let keySequence = 0
const nextKey = () => `charge-${++keySequence}`

function newServiceId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : ''
}

function isV2(draft: CalculatedDraftHistoryEntry): draft is CalculatedDraftRecordV2 {
  return 'pricingEngine' in draft
}

function sameForm(a: DraftForm, b: DraftForm): boolean {
  // Charge keys are React identities, not values.
  const strip = (form: DraftForm) => JSON.stringify({ ...form, charges: form.charges.map((charge) => ({ ...charge, key: '' })) })
  return strip(a) === strip(b)
}

function sameBasis(a: BasisForm, b: BasisForm): boolean {
  return a.mode === b.mode && a.quoteId === b.quoteId && a.profileId === b.profileId
}

/**
 * The saved draft's inputs (weight, making, charges, method, tax), reopened as engine v1's editor reopens them
 * (CalculatedPriceDraftEditor.tsx `savedForm`); a USD store's engine v1 draft prefills its fields (the same values, never
 * converted). The pricing basis is never reopened: every draft, a later revision too, starts with the mode, the gold
 * quote and the rate source unchosen: never preselected.
 */
export function reopenedForm(current: CalculatedDraftHistoryEntry | null, choices: PricingChoices, language: ManagerLanguage): DraftForm {
  if (!current || choices.sellingCurrency === null) return emptyDraftForm()
  if (isV2(current)) return current.sellingCurrency === choices.sellingCurrency ? formFromInputsV2(current.inputs, nextKey, language) : emptyDraftForm()
  return choices.sellingCurrency === CALCULATED_PRICING_CURRENCY ? formFromInputsV2(inputsV2FromV1(current.inputs), nextKey, language) : emptyDraftForm()
}

function instant(value: string): ReactNode {
  return <QuoteInstant iso={value} />
}

/**
 * Why the basis is not complete, on its own anchor: the first thing to choose. In an object, so that the catalogue reads
 * it.
 */
const BASIS_ERROR_TEXT: Readonly<Partial<Record<BasisState['kind'], string>>> = {
  choose_mode: 'Choisissez comment l’or de ce bijou est compté.',
  no_quote: 'Aucun cours de l’or actif ne convient : saisissez-en un dans Cours de l’or.',
  choose_quote: 'Choisissez un cours de l’or.',
  choose_profile: 'Choisissez une source de taux.',
  rate_unavailable: 'Cette source n’a pas de taux actif pour ces deux monnaies : choisissez une autre source.',
}

function basisError(state: BasisState): string | null {
  return BASIS_ERROR_TEXT[state.kind] ?? null
}

/** The card that shows the basis error's anchor: where the missing choice is made. */
function basisErrorCard(state: BasisState): 'mode' | 'quote' | 'source' | null {
  switch (state.kind) {
    case 'choose_mode': return 'mode'
    case 'no_quote': case 'choose_quote': return 'quote'
    case 'choose_profile': case 'rate_unavailable': return 'source'
    default: return null
  }
}

/** « À jour », or « Périmé · n jours » past seven days: a reminder, never a block. */
function Freshness({ createdAt, evaluatedAt }: { createdAt: string; evaluatedAt: string }) {
  const freshness = goldQuoteFreshness(createdAt, evaluatedAt)
  if (!freshness) return null
  return freshness.stale ? <Badge tone="incomplete"><T m={"Périmé · {0} jours"} v0={freshness.ageDays} /></Badge> : <Badge tone="published"><T>À jour</T></Badge>
}

/** One quote as a radio card: its price per gram and currency, its karat, number and age, and its freshness. */
function QuoteCard({ quote, checked, onChange, evaluatedAt }: { quote: QuoteOption; checked: boolean; onChange: () => void; evaluatedAt: string }) {
  const ids = { title: useId(), meta: useId(), badge: useId() }
  const freshness = goldQuoteFreshness(quote.createdAt, evaluatedAt)
  return <label className="v2-choice v2-calc__quote">
    <input type="radio" name="calc-quote" value={String(quote.id)} checked={checked} onChange={onChange} className="v2-choice__input" aria-labelledby={`${ids.title} ${ids.meta} ${ids.badge}`} />
    <span className="v2-choice__radio" aria-hidden="true" />
    <span className="v2-choice__body">
      <span className="v2-choice__title-row" id={ids.title}><span className="v2-choice__title"><T m={"{0} par gramme"} v0={<PerGram amount={quote.amountPerGram} currency={quote.currency} />} /></span> <span className="v2-calc__code"><Ltr>{quote.currency}</Ltr></span></span>
      <span className="v2-choice__description" id={ids.meta}><T m={"Or {0} carats · cours n° {1} · saisi {2}"} v0={quote.karat} v1={quote.id} v2={freshness ? <T>{quoteAgeLabel(freshness.ageDays)}</T> : <time dateTime={quote.createdAt}><Ltr>{instant(quote.createdAt)}</Ltr></time>} /></span>
    </span>
    <span className="v2-calc__quote-badge" id={ids.badge}><Freshness createdAt={quote.createdAt} evaluatedAt={evaluatedAt} /></span>
  </label>
}

function ExactTerm({ text, currency }: { text: string; currency: RegistryCurrency }) {
  const value = parseSignedRationalText(text)
  return value ? <ExactMoney value={value} currency={currency} /> : null
}

function Card({ id, title, lede, children, className }: { id: string; title: ReactNode; lede?: ReactNode; children?: ReactNode; className?: string }) {
  return <section className={`v2-panel v2-calc__card${className ? ` ${className}` : ''}`} aria-labelledby={id}>
    <h2 id={id} className="v2-calc__card-title">{title}</h2>
    {lede && <p className="v2-calc__card-lede">{lede}</p>}
    {children}
  </section>
}

function BasisErrorAnchor({ message }: { message: string | undefined }) {
  return message ? <p className="v2-calc__error" id={fieldId('basis')} tabIndex={-1} role="alert"><T>{message}</T></p> : null
}

/** The gold basis: the mode card, the quote card (with the karat), the rate source card and the rounding card. */
function BasisCards({ choices, basis, state, form, errorFor, evaluatedAt, deactivated, onBasis, onForm }: {
  choices: PricingChoices; basis: BasisForm; state: BasisState; form: DraftForm; errorFor: (field: string) => string | undefined; evaluatedAt: string
  deactivated: { readonly label: string } | null; onBasis: (patch: Partial<BasisForm>) => void; onForm: (patch: Partial<DraftForm>) => void
}) {
  const ts = useTs()
  const selling = choices.sellingCurrency!
  const karat = isKarat(Number(form.karat)) ? Number(form.karat) as Karat : null
  const options = 'options' in state ? state.options : []
  const quote = 'quote' in state ? state.quote : null
  const ready = state.kind === 'ready' ? state : null
  const quoteFreshness = quote ? goldQuoteFreshness(quote.createdAt, evaluatedAt) : null
  const rate = ready?.mode === 'converted' ? ready.rate : null
  const rateFreshness = rate ? goldQuoteFreshness(rate.createdAt, evaluatedAt) : null
  const indicative = ready?.mode === 'converted' ? indicativePerGram(ready.quote, ready.rate, selling) : null
  const choose = (mode: GoldMode) => onBasis({ mode, quoteId: '', profileId: '' })
  const errorCard = basisErrorCard(state)
  const basisMessage = errorFor('basis')
  return <>
    <Card id="calc-gold" title={<T>Comment l’or de ce bijou est-il compté ?</T>} lede={<T>Choisissez une option. Rien n’est choisi à l’avance.</T>}>
      <fieldset className="v2-choice-group v2-calc__modes" aria-labelledby="calc-gold">
        <Choice name="calc-gold-mode" value="direct" checked={basis.mode === 'direct'} onChange={() => choose('direct')}
          title={`Prix de l’or saisi en ${selling}`} description={`Vous utilisez un cours de l’or exprimé directement en ${selling}. Aucun taux de change n’est utilisé.`} />
        <Choice name="calc-gold-mode" value="converted" checked={basis.mode === 'converted'} onChange={() => choose('converted')}
          title="Prix de l’or dans une autre monnaie, converti" description={`Vous utilisez un cours dans une autre monnaie. Le Manager convertit la valeur de l’or en ${selling} avec la source de taux que vous choisissez.`} />
      </fieldset>
      {errorCard === 'mode' && <BasisErrorAnchor message={basisMessage} />}
    </Card>

    <Card id="calc-quote" title={karat === null ? <T>Cours de l’or</T> : basis.mode === 'direct' ? <T m={"Cours de l’or · or {0} carats · en {1}"} v0={karat} v1={selling} /> : <T m={"Cours de l’or · or {0} carats"} v0={karat} />}
      lede={basis.mode === ''
        ? <T>Choisissez d’abord comment l’or est compté : les cours correspondants s’afficheront ici.</T>
        : karat === null ? <T>Choisissez le titre de l’or : les cours actifs de ce titre s’afficheront ici.</T>
          : basis.mode === 'direct' ? <T m={"Les cours actifs de ce titre en {0}. Choisissez-en un."} v0={selling} />
            : <T m={"Les cours actifs de ce titre, dans une autre monnaie que {0}. Choisissez celui à utiliser."} v0={selling} />}>
      <div className="v2-calc__karat">
        <SelectField id={fieldId('karat')} label="Titre de l’or" value={form.karat} error={errorFor('karat')} onChange={(event) => onForm({ karat: event.target.value })}>
          <option value="" disabled>{ts('Choisir un titre…')}</option>
          {GOLD_QUOTE_KARATS.map((value) => <option key={value} value={value}>{ts(karatLabel(value))}</option>)}
        </SelectField>
      </div>
      {basis.mode !== '' && karat !== null && <>
        {options.length > 0
          ? <fieldset className="v2-choice-group v2-calc__quotes" aria-labelledby="calc-quote">
            {options.map((each) => <QuoteCard key={each.id} quote={each} checked={basis.quoteId === String(each.id)} onChange={() => onBasis({ quoteId: String(each.id) })} evaluatedAt={evaluatedAt} />)}
          </fieldset>
          : <div className="v2-calc__none">
            <Icon name="coins" size={24} />
            <h3>{basis.mode === 'direct' ? <T m={"Aucun cours actif pour l’or {0} carats en {1}"} v0={karat} v1={selling} /> : <T m={"Aucun cours actif pour l’or {0} carats dans une autre monnaie que {1}"} v0={karat} v1={selling} />}</h3>
            <p>{basis.mode === 'direct'
              ? <T m={"Ajoutez un cours dans « Cours de l’or », puis revenez ici. Si votre cours est dans une autre monnaie, choisissez plutôt « Prix de l’or dans une autre monnaie, converti »."} />
              : <T m={"Ajoutez un cours dans « Cours de l’or », puis revenez ici. Si votre cours est en {0}, choisissez plutôt « Prix de l’or saisi en {0} »."} v0={selling} />}</p>
            <Link href="/manager/gold-rates" className={buttonClassName('secondary')}><Icon name="plus" /><span><T>Ajouter un cours de l’or</T></span></Link>
          </div>}
        {options.length > 0 && <p className="v2-calc__card-link"><Link href="/manager/gold-rates"><T>Gérer les cours de l’or</T></Link></p>}
        {quote && basis.mode === 'direct' && <p className="v2-calc__card-info"><Icon name="info" size={16} /><T m={"Pas de source de taux : l’or est déjà en {0}."} v0={selling} /></p>}
        {quote && quoteFreshness?.stale && <Alert tone="warning" live="off" title={`Cours de l’or ${quote.karat} carats périmé`}>
          <T m={"Le cours n° {0} a été saisi le {1}, {2}. Il reste utilisable : vérifiez-le avant de calculer, d’approuver ou d’activer ce prix."} v0={quote.id} v1={<Ltr>{instant(quote.createdAt)}</Ltr>} v2={quoteAgeLabel(quoteFreshness.ageDays)} /></Alert>}
      </>}
      {errorCard === 'quote' && <BasisErrorAnchor message={basisMessage} />}
    </Card>

    {basis.mode === 'converted' && <Card id="calc-source" title={<T>Source de taux</T>} lede={<T>Le taux de la source choisie est repris tel quel. Aucun autre taux n’est utilisé à sa place.</T>}>
      {deactivated && <Alert tone="warning" live="off" title="Source de taux désactivée">
        <T m={"La source « {0} » de ce calcul a été désactivée : choisissez une source active. Ses taux restent dans l’historique."} v0={<Content>{deactivated.label}</Content>} /></Alert>}
      {!quote
        ? <p className="v2-calc__card-info"><Icon name="info" size={16} /><T>Choisissez d’abord un cours de l’or : la source convertit sa monnaie.</T></p>
        : choices.profiles.length === 0
          ? <Alert tone="warning" live="off" title="Aucune source de taux active" actions={<Link href="/manager/exchange-rates"><T>Gérer les taux de change</T></Link>}>
            <T>Ajoutez une source de taux et son taux avant de convertir le prix de l’or.</T></Alert>
          : <div className="v2-calc__source-field"><SelectField id={fieldId('profile')} label="Source de taux" value={basis.profileId} error={errorFor('profile')}
            help={choices.profiles.length === 1 ? 'Une source active. Une source désactivée n’est pas proposée.' : `${choices.profiles.length} sources actives. Une source désactivée n’est pas proposée.`}
            onChange={(event) => onBasis({ profileId: event.target.value })}>
            <option value="" disabled>{ts('Choisir une source…')}</option>
            {choices.profiles.map((profile) => <option key={profile.id} value={profile.id}>{ts('{0} · {1}', [profile.label, ts(profileKindLabel(profile.kind))])}</option>)}
          </SelectField></div>}
      {state.kind === 'rate_unavailable' && <>
        <Alert tone="danger" live="off" title={`Pas de taux ${state.quote.currency} → ${selling} dans cette source`}>
          <T>Aucun autre taux n’est utilisé à la place, et aucun taux inverse n’est calculé. Ajoutez ce taux dans la source, ou choisissez une autre source.</T></Alert>
        <p className="v2-calc__card-actions"><Link href="/manager/exchange-rates" className={buttonClassName('secondary')}><Icon name="plus" /><span><T m={"Ajouter le taux {0} → {1}"} v0={<Ltr>{state.quote.currency}</Ltr>} v1={<Ltr>{selling}</Ltr>} /></span></Link> <span><T>ou choisissez une autre source.</T></span></p>
      </>}
      {rate && <div className="v2-basis__rate" data-testid="basis-rate">
        <div className="v2-basis__rate-main">
          <p className="v2-basis__rate-label"><T>Taux utilisé</T></p>
          <p className="v2-basis__rate-value"><Rate rate={rate.rate} base={rate.base} quote={rate.quote} /></p>
          <p className="v2-basis__meta"><T m={"Taux n° {0} · saisi par {1} le {2}"} v0={rate.id} v1={<Content>{rate.createdBy}</Content>} v2={<time dateTime={rate.createdAt}><Ltr>{instant(rate.createdAt)}</Ltr></time>} /></p>
        </div>
        <Freshness createdAt={rate.createdAt} evaluatedAt={evaluatedAt} />
      </div>}
      {rate && indicative && <p className="v2-basis__indicative" data-testid="basis-indicative"><Badge tone="illustrative"><T>Indicatif</T></Badge> <span><T m={"Soit environ {0} par gramme. Ce chiffre aide à comparer ; le calcul utilise le cours et le taux exacts."} v0={<PerGram amount={indicative} currency={selling} />} /></span></p>}
      {rate && rateFreshness?.stale && <Alert tone="warning" live="off" title="Taux de plus de 7 jours">
        <T m={"Le taux n° {0} a été saisi le {1}, {2}. Il reste utilisable : vérifiez-le avant de calculer, d’approuver ou d’activer ce prix."} v0={rate.id} v1={<Ltr>{instant(rate.createdAt)}</Ltr>} v2={quoteAgeLabel(rateFreshness.ageDays)} /></Alert>}
      {errorCard === 'source' && <BasisErrorAnchor message={basisMessage} />}
    </Card>}

    <Card id="calc-rounding" title={<T>Arrondi</T>}>
      <div className="v2-basis__rounding" data-testid="basis-rounding">
        <Icon name="circle-dashed" size={20} />
        <p><T m={"Palier de la boutique : {0}. Le prix TTC sera arrondi au multiple de {0} le plus proche."} v0={<Money minor={choices.increment} currency={selling} />} /></p>
        <Link href="/manager/price-rounding"><T>Modifier l’arrondi</T></Link>
      </div>
    </Card>
  </>
}

/** « Bijou, façon et taxe »: the reopened values as a summary; « Modifier ces éléments » opens the fields. */
/** A fixed amount as typed (« 5000 », « 1000,5 »), shown as money (« 5 000 DZD ») when it reads as one; else as typed. */
function TypedAmount({ text, currency }: { text: string; currency: RegistryCurrency }) {
  const language = useManagerLanguage()
  const typed = readTypedDecimal(text, language)
  const parsed = typed.ok ? parseScaledDecimal(typed.text, 2) : null
  return parsed?.ok ? <ExactMoney value={fromScaled(parsed.units, 2)} currency={currency} /> : <Ltr>{`${text} ${currency}`}</Ltr>
}

function ProductSummary({ form, currency, chargesTotal }: { form: DraftForm; currency: RegistryCurrency; chargesTotal: ReactNode }) {
  const missing = <span className="v2-calc__missing"><T>À saisir</T></span>
  return <dl className="v2-calc__summary">
    <div><dt><T>Poids net</T></dt><dd>{form.netWeight ? <Ltr>{`${form.netWeight} g`}</Ltr> : missing}</dd></div>
    <div><dt><T>Façon</T></dt><dd>{form.making
      ? form.makingKind === 'fixed' ? <T m={"{0} · montant fixe"} v0={<TypedAmount text={form.making} currency={currency} />} /> : <T m={"{0} par gramme net"} v0={<Ltr>{`${form.making} ${currency}`}</Ltr>} />
      : missing}</dd></div>
    <div><dt><T>Frais</T></dt><dd>{form.charges.length === 0 ? <T>Aucun</T> : chargesTotal ? <T m={"{0} frais · {1}"} v0={form.charges.length} v1={chargesTotal} /> : <T m={"{0} frais"} v0={form.charges.length} />}</dd></div>
    <div><dt><T>Méthode</T></dt><dd>{form.methodKind === 'cost_plus' && form.markup
      ? <T m={"Coût + {0} %"} v0={<Ltr>{form.markup}</Ltr>} />
      : form.methodKind === 'gold_multiplier' && form.multiplier ? <T m={"Or × {0}, plus façon et frais"} v0={<Ltr>{form.multiplier}</Ltr>} /> : missing}</dd></div>
    <div><dt><T>Taxe</T></dt><dd>{form.taxRate
      ? form.taxMode === 'exclusive' ? <T m={"{0} % ajoutés au hors taxe · aperçu, non validée"} v0={<Ltr>{form.taxRate}</Ltr>} /> : <T m={"{0} % compris dans le prix · aperçu, non validée"} v0={<Ltr>{form.taxRate}</Ltr>} />
      : missing}</dd></div>
  </dl>
}

/**
 * The calculated-price draft screen, engine v2. Presentational: the caller supplies the product, the pricing choices
 * the server read (active quotes, sources, rates, the store's step), the product's draft chain (null when it cannot be
 * verified), the submitter, the server-rendered readiness section, and the product's steps and stale-approval notice
 * read from the same evaluation. After a confirmed save the page is refreshed so that the server reads the new draft
 * and evaluates it; any other answer only marks the section out of date, by engine v1's rule (readiness-after-save.ts).
 */
export function CalculatedPriceDraftEditorV2({ product, choices, drafts, submit, writable, readiness, evaluatedAt, lifecycle = FIRST_STEP, stale = null }: {
  product: { readonly id: number; readonly name: string }
  /**
   * Outside the local database profile (database/v3), the engine-v2 write controls are disabled, with a clear
   * explanation. The page passes `databaseAuthority() === 'v3'`: engine-v2 drafts are saved on V3 only. When false the
   * preview still works, both save buttons are shown as disabled with their hint, and the form sends nothing.
   */
  writable: boolean
  choices: PricingChoices
  drafts: readonly CalculatedDraftHistoryEntry[] | null
  submit: DraftSubmitterV2
  readiness?: ReactNode
  evaluatedAt: string
  lifecycle?: LifecycleModel
  stale?: StaleParts | null
}) {
  const ts = useTs()
  const language = useManagerLanguage()
  const router = useRouter()
  const [refreshing, startRefresh] = useTransition()
  const [readinessState, setReadinessState] = useState<'current' | 'updated' | 'stale'>('current')
  const wasRefreshing = useRef(false)
  useEffect(() => {
    if (wasRefreshing.current && !refreshing) setReadinessState((state) => state === 'current' ? 'updated' : state)
    wasRefreshing.current = refreshing
  }, [refreshing])
  const current = drafts && drafts.length ? drafts[drafts.length - 1] : null
  const currentV2 = current && isV2(current) ? current : null
  const [baseline, setBaseline] = useState<Baseline>(() => ({ form: reopenedForm(current, choices, language), basis: EMPTY_BASIS }))
  const [form, setForm] = useState<DraftForm>(baseline.form)
  const [basis, setBasis] = useState<BasisForm>(baseline.basis)
  // The reopened values show as a summary; a first draft, with nothing to reopen, opens its fields.
  const [editing, setEditing] = useState(() => baseline.form.netWeight === '')
  const [checked, setChecked] = useState(false)
  const [serverErrors, setServerErrors] = useState<DraftErrors>({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  const ids = { inputs: useId(), preview: useId(), history: useId(), fields: useId(), product: useId() }

  const dirty = !sameForm(form, baseline.form) || !sameBasis(basis, baseline.basis)
  const { pending, stay } = useUnsavedChangesGuard(dirty && !busy)

  // A new current draft (after a save and its refresh) becomes the starting point only when nothing is being edited.
  // Adjusted while rendering, as React recommends for state derived from a changed prop (no effect).
  const [seenCurrent, setSeenCurrent] = useState(current?.id ?? null)
  if ((current?.id ?? null) !== seenCurrent) {
    setSeenCurrent(current?.id ?? null)
    if (!dirty) {
      const next = { form: reopenedForm(current, choices, language), basis: EMPTY_BASIS }
      setBaseline(next); setForm(next.form); setBasis(next.basis)
    }
  }

  const currency = choices.sellingCurrency
  const karat = isKarat(Number(form.karat)) ? Number(form.karat) as Karat : null
  const state = useMemo(() => resolveBasis(choices, basis, karat), [choices, basis, karat])
  const live = useMemo(() => {
    if (currency === null) return null
    const read = inputsFromFormV2(form, language)
    const missing = basisError(state)
    if (state.kind !== 'ready') return { kind: 'basis' as const, errors: { ...(read.ok ? {} : read.errors), ...(missing ? { basis: missing } : {}) } as DraftErrors }
    if (!read.ok) return { kind: 'incomplete' as const, errors: read.errors }
    const result = previewCalculation(read.inputs, state, choices)
    if (!result) return { kind: 'basis' as const, errors: {} as DraftErrors }
    if (!result.ok) return { kind: 'invalid' as const, errors: draftErrorsFromEngineV2(result.errors, currency) }
    return { kind: 'ok' as const, inputs: read.inputs, basis: state, result, errors: {} as DraftErrors }
  }, [currency, form, language, state, choices])

  // The preview equals the saved draft: same inputs, quote, rate and step, hence the same price (the server would answer
  // `unchanged`). The basis is chosen anew on every draft, so only the inputs are compared with the reopened ones.
  const sameAsSaved = live?.kind === 'ok' && currentV2 !== null && sameForm(form, baseline.form)
    && live.basis.quote.id === currentV2.bindings.quote.quoteId && (live.basis.rate?.id ?? null) === (currentV2.bindings.rateEntry?.rateEntryId ?? null)
    && choices.increment === currentV2.bindings.storeRules.increment && live.result.value.grossMinor.toString() === currentV2.result.grossMinor

  const errors: DraftErrors = checked ? { ...(live?.errors ?? {}), ...serverErrors } : {}
  const errorFor = (field: string) => errors[field]
  // A field of « Bijou, façon et taxe » with an error is never hidden behind the summary.
  const fieldsOpen = editing || Object.keys(errors).some((field) => !CARD_FIELDS.has(field))

  function updateForm(patch: Partial<DraftForm>) {
    setForm((previous) => ({ ...previous, ...patch }))
    setServerErrors({})
  }
  function updateBasis(patch: Partial<BasisForm>) {
    setBasis((previous) => ({ ...previous, ...patch }))
    setServerErrors({})
  }
  function updateCharge(key: string, patch: Partial<ChargeForm>) {
    setForm((previous) => ({ ...previous, charges: previous.charges.map((charge) => charge.key === key ? { ...charge, ...patch } : charge) }))
    setServerErrors({})
  }

  function focusFirstError(found: DraftErrors) {
    const first = orderedErrorFieldsV2(form).find((field) => found[field])
    if (!first) return
    // The basis error's anchor and the fields render with the errors: focus after this render.
    requestAnimationFrame(() => (document.getElementById(fieldId(first)) ?? document.getElementById(fieldId('result')))?.focus())
  }

  function refreshPage() {
    setReadinessState('current')
    startRefresh(() => router.refresh())
  }

  function markReadinessStale() {
    if (readiness) setReadinessState('stale')
  }

  const readinessActions: ReadinessActions = {
    locked: refreshing,
    afterDecision: (outcome) => {
      const effect = readinessAfterDecision(outcome, dirty)
      if (effect === 'refresh') refreshPage()
      else if (effect === 'stale') markReadinessStale()
      return effect
    },
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!writable || refreshing || busy || sameAsSaved) return
    setMessage(null)
    setChecked(true)
    if (!live || live.kind !== 'ok') { focusFirstError(live?.errors ?? {}); return }
    const { inputs, result } = live
    const request = draftRequestV2(current?.id ?? null, live.basis, inputs, result)
    setBusy(true)
    let outcome: DraftOutcomeV2
    try { outcome = await submit(request) } catch { outcome = { status: 'failed' } }
    switch (outcome.status) {
      case 'saved': {
        // The next revision starts with the basis unchosen, as every draft does: nothing is preselected.
        const saved = { form: formFromInputsV2(inputs, nextKey, language), basis: EMPTY_BASIS }
        setBaseline(saved); setForm(saved.form); setBasis(EMPTY_BASIS); setChecked(false); setEditing(false)
        setMessage({ tone: 'success', title: `Brouillon de prix calculé enregistré · ${draftRevisionLabel(outcome.revision)}`, text: 'Le prix de vente du bijou n’a pas changé. Ce calcul n’est ni approuvé ni publié.' })
        break
      }
      case 'conflict': setMessage({ tone: 'warning', title: 'Le brouillon a changé entre-temps', text: 'Rien n’a été enregistré. Un autre enregistrement est maintenant le brouillon actuel ; vos saisies sont conservées ici. Rechargez la page pour le voir avant de recommencer.' }); break
      case 'quote_changed': setMessage({ tone: 'warning', title: 'Le cours de l’or a changé entre-temps', text: 'Rien n’a été enregistré. Rechargez la page pour utiliser le cours actuel, puis vérifiez le calcul.' }); break
      case 'rate_changed': setMessage({ tone: 'warning', title: 'Le taux de change a changé entre-temps', text: 'Rien n’a été enregistré. Rechargez la page pour utiliser le taux actuel, puis vérifiez le calcul.' }); break
      case 'store_rules_changed': setMessage({ tone: 'warning', title: 'L’arrondi des prix a changé entre-temps', text: 'Rien n’a été enregistré. Rechargez la page pour utiliser l’arrondi actuel, puis vérifiez le calcul.' }); break
      case 'profile_unavailable': setMessage({ tone: 'warning', title: 'La source de taux n’est plus disponible', text: 'Rien n’a été enregistré. La source choisie a été désactivée : rechargez la page et choisissez une source active.' }); break
      case 'rate_unavailable': setMessage({ tone: 'warning', title: 'Aucun taux actif dans cette source', text: 'Rien n’a été enregistré. La source n’a plus de taux pour ces deux monnaies : ajoutez-le, ou choisissez une autre source.' }); break
      case 'currency_unavailable': setMessage({ tone: 'warning', title: 'La monnaie de vente a changé', text: 'Rien n’a été enregistré. La monnaie de vente de la boutique a changé : rechargez la page.' }); break
      case 'unchanged': setMessage({ tone: 'info', title: 'Rien n’a été enregistré', text: 'Ce calcul est identique au brouillon actuel : même cours, même taux, même arrondi et mêmes éléments.' }); break
      case 'preview_mismatch': setMessage({ tone: 'danger', title: 'Calcul non confirmé par le serveur', text: 'Le serveur n’obtient pas le même résultat que l’aperçu. Rien n’a été enregistré ; rechargez la page avant de réessayer.' }); break
      case 'invalid':
        setServerErrors({ result: 'Le serveur a refusé ce calcul.' })
        setMessage({ tone: 'danger', title: 'Calcul refusé', text: 'Le serveur a refusé ce calcul. Rien n’a été enregistré.' })
        break
      case 'not_found': setMessage({ tone: 'danger', title: 'Bijou introuvable', text: 'Ce bijou n’existe plus. Rien n’a été enregistré.' }); break
      default: setMessage(UNKNOWN_OUTCOME)
    }
    // One decision point (readiness-after-save.ts): the page refreshes only after a confirmed save, the form then
    // holding exactly the saved values; the server answers with no history, so the refresh reads it.
    const effect = readinessAfterSave(saveStatusForReadiness(outcome.status), true)
    if (effect === 'refresh') refreshPage()
    else if (effect === 'stale') markReadinessStale()
    setBusy(false)
  }

  const header = <header className="v2-calc__head" data-stale={stale ? '' : undefined}>
    <Link href={`/manager/${product.id}`} className="v2-calc__back"><Icon name="arrow-left" size={16} className="v2-mirror" /><span><T>Retour au bijou</T></span></Link>
    <h1><Content>{product.name}</Content></h1>
    <p className="v2-calc__lede">{stale
      ? <T>Prix calculé · le calcul approuvé n’est plus à jour. Le prix en vente ne change pas tant que vous ne publiez rien.</T>
      : <T>Prix calculé · brouillon. Préparez un prix à partir du cours de l’or. Un brouillon de calcul ne change pas le prix de vente du bijou, n’est ni approuvé ni publié, et n’apparaît pas dans la boutique.</T>}</p>
    {stale && <Badge tone="incomplete" className="v2-calc__head-badge"><T>Approbation périmée</T></Badge>}
  </header>
  const status = <div className="v2-calc__status" role="status" aria-live="polite">
    {message && <Alert tone={message.tone} live="off" title={message.title}><T>{message.text}</T></Alert>}
  </div>

  if (drafts === null) {
    return <div className="v2-calc">
      {header}
      {status}
      <Alert tone="danger" title="Historique incohérent"><T m={"{0} ne peut pas être vérifié : aucun calcul n’est affiché ni enregistré. {1}"} v0={<T m={"L’historique des brouillons de ce bijou"} />} v1={<T m={"Rien n’a été modifié."} />} /></Alert>
    </div>
  }

  const deactivatedProfile = currentV2?.bindings.profile && !choices.profiles.some((each) => each.id === currentV2.bindings.profile!.profileId) ? currentV2.bindings.profile : null
  const notReady = live?.kind === 'basis'
  const saveBlock: SaveBlock | null = writable ? saveBlockOf(state, live?.kind ?? null, sameAsSaved) : 'unavailable'
  const facts: BreakdownFacts | null = sameAsSaved && currentV2
    ? breakdownOfDraft(currentV2)
    : live?.kind === 'ok' && currency !== null
      ? {
        currency, inputs: live.inputs, evidence: evidenceOfV2(live.result.value), increment: choices.increment,
        result: previewOfV2(live.result.value),
        quote: { amountPerGram: live.basis.quote.amountPerGram, currency: live.basis.quote.currency },
        rate: live.basis.rate ? { id: live.basis.rate.id, rate: live.basis.rate.rate, base: live.basis.rate.base, quote: live.basis.rate.quote } : null,
      }
      : null
  const saveButton = (testId: string) => <Button type="submit" form={EDITOR_ID} variant="primary" icon="cloud-check" aria-disabled={saveBlock !== null || undefined} loading={busy || refreshing} aria-describedby={`${ids.inputs}-note`} data-testid={testId}><T>Enregistrer le calcul</T></Button>
  const lifecycleCard = <PriceLifecycle model={lifecycle} />

  return <div className="v2-calc" data-stale={stale ? '' : undefined}>
    {header}
    {status}
    {currency === null && <Alert tone="warning" live="off" title="Prix calculé indisponible : monnaie de vente non prise en charge">
      <T>La monnaie de vente de la boutique ne figure pas dans la liste des monnaies prises en charge. Choisissez-la dans les réglages de la boutique ; les brouillons déjà enregistrés restent consultables ci-dessous, sans être recalculés.</T></Alert>}
    {!writable && currency !== null && <Alert tone="info" live="off" title="Modifications indisponibles">
      <T>Le calcul s’affiche en lecture seule : cette installation n’enregistre pas les brouillons de prix calculé en plusieurs monnaies pour le moment. Vous pouvez voir l’aperçu, mais rien ne sera enregistré.</T></Alert>}

    {stale && <div className="v2-calc__top">
      <div className="v2-calc__top-main">{lifecycleCard}{stale.main}</div>
      <div className="v2-calc__top-aside">{stale.aside}</div>
    </div>}

    <div className="v2-calc__layout">
      <div className="v2-calc__main">
        {!stale && lifecycleCard}
        {currency !== null && <form id={EDITOR_ID} tabIndex={-1} className="v2-calc__form" noValidate onSubmit={(event) => void submitForm(event)} aria-labelledby={ids.inputs}>
          <h2 id={ids.inputs} className="v2-sr-only"><T>Éléments du calcul</T></h2>
          <fieldset className="v2-calc__fieldset" disabled={busy || refreshing}>
            <legend className="v2-sr-only"><T>Éléments du calcul</T></legend>
            <BasisCards choices={choices} basis={basis} state={state} form={form} errorFor={errorFor} evaluatedAt={evaluatedAt} deactivated={deactivatedProfile} onBasis={updateBasis} onForm={updateForm} />

            <Card id={ids.product} title={<T>Bijou, façon et taxe</T>} className="v2-calc__product"
              lede={baseline.form.netWeight ? <T>Repris de votre dernier calcul. Vous pouvez les modifier ici.</T> : <T>Saisissez le poids, la façon, la méthode et la taxe de ce calcul.</T>}>
              {!fieldsOpen && <ProductSummary form={form} currency={currency} chargesTotal={facts && form.charges.length > 0 ? <ExactTerm text={facts.evidence.chargesTotal} currency={facts.currency} /> : null} />}
              {baseline.form.netWeight !== '' && <Button variant="secondary" icon="pencil-simple" aria-expanded={fieldsOpen} aria-controls={ids.fields} onClick={() => setEditing(!fieldsOpen)}>
                {fieldsOpen ? <T>Replier ces éléments</T> : <T>Modifier ces éléments</T>}</Button>}
              <div id={ids.fields} className="v2-calc__fields" hidden={!fieldsOpen}>
                <MoneyField id={fieldId('netWeightGrams')} label="Poids net d’or" currency="g" help="Jusqu’à trois décimales, au plus 1 000 g." value={form.netWeight} error={errorFor('netWeightGrams')} onChange={(event) => updateForm({ netWeight: event.target.value })} />

                <div className="v2-calc__group">
                  <h3><T>Façon</T></h3>
                  <ChoiceGroup legend="Mode de façon">
                    <Choice name="calc-making-kind" value="fixed" checked={form.makingKind === 'fixed'} onChange={() => updateForm({ makingKind: 'fixed' })} title="Montant fixe" description="Un montant pour le bijou, jusqu’à deux décimales." />
                    <Choice name="calc-making-kind" value="per_gram" checked={form.makingKind === 'per_gram'} onChange={() => updateForm({ makingKind: 'per_gram' })} title="Par gramme net" description="Un montant par gramme d’or, jusqu’à quatre décimales." />
                  </ChoiceGroup>
                  <MoneyField id={fieldId(form.makingKind === 'fixed' ? 'making.amount' : 'making.amountPerGram')} label={form.makingKind === 'fixed' ? 'Façon' : 'Façon par gramme net'} currency={form.makingKind === 'fixed' ? currency : `${currency}/g`} help="0 si aucune." value={form.making} error={errorFor(form.makingKind === 'fixed' ? 'making.amount' : 'making.amountPerGram')} onChange={(event) => updateForm({ making: event.target.value })} />
                </div>

                <div className="v2-calc__group">
                  <h3><T>Frais détaillés</T></h3>
                  <p><T>Pierres, sertissage, finition, certification, emballage ou production par un tiers. Chaque frais a sa propre identité : une ligne de facture fournisseur, ou un identifiant de service interne. Une même identité ne peut pas être comptée deux fois.</T></p>
                  <Alert tone="info" live="off" title="Chevauchement avec la façon : à examiner après l’enregistrement"><T>La façon peut déjà inclure un service détaillé ici. Chaque ligne s’examine dans « Préparation à l’approbation », pour le brouillon enregistré ; une nouvelle révision exige un nouvel examen, exigé avant toute approbation (décision A1).</T></Alert>
                  {form.charges.length === 0 && <p className="v2-calc__empty"><T>Aucun frais détaillé.</T></p>}
                  <ol className="v2-calc__charges">{form.charges.map((charge, index) => <ChargeRow key={charge.key} index={index} charge={charge} currency={currency} errorFor={errorFor} onChange={(patch) => updateCharge(charge.key, patch)} onRemove={() => updateForm({ charges: form.charges.filter((each) => each.key !== charge.key) })} />)}</ol>
                  <Button icon="plus" onClick={() => updateForm({ charges: [...form.charges, emptyCharge(nextKey())] })}><T>Ajouter un frais</T></Button>
                </div>

                <div className="v2-calc__group">
                  <h3><T>Méthode</T></h3>
                  <ChoiceGroup legend="Méthode de calcul">
                    <Choice id={fieldId('method.kind')} name="calc-method-kind" value="cost_plus" checked={form.methodKind === 'cost_plus'} onChange={() => updateForm({ methodKind: 'cost_plus' })} title="Coût + marge" description="(or + façon + frais) × (1 + marge)." />
                    <Choice name="calc-method-kind" value="gold_multiplier" checked={form.methodKind === 'gold_multiplier'} onChange={() => updateForm({ methodKind: 'gold_multiplier' })} title="Multiplicateur sur l’or" description="or × multiplicateur + façon + frais." />
                  </ChoiceGroup>
                  {errorFor('method.kind') && <p className="v2-calc__error" role="alert"><T>{errorFor('method.kind')}</T></p>}
                  {form.methodKind === 'cost_plus' && <MoneyField id={fieldId('method.markupPercent')} label="Marge" currency="%" help="De 0 à 500 %, jusqu’à deux décimales." value={form.markup} error={errorFor('method.markupPercent')} onChange={(event) => updateForm({ markup: event.target.value })} />}
                  {form.methodKind === 'gold_multiplier' && <MoneyField id={fieldId('method.multiplier')} label="Multiplicateur sur l’or" currency="×" help="De 0,01 à 10, jusqu’à deux décimales." value={form.multiplier} error={errorFor('method.multiplier')} onChange={(event) => updateForm({ multiplier: event.target.value })} />}
                </div>

                <div className="v2-calc__group">
                  <h3><T>Taxe (aperçu)</T></h3>
                  <Alert tone="info" live="off" title="Aucune règle fiscale validée"><T>Le mode et le taux ne servent qu’à l’aperçu arithmétique. Ils ne sont ni confirmés ni validés juridiquement ; hors taxe à 0 % est seulement la valeur de départ.</T></Alert>
                  <div className="v2-calc__grid">
                    <SelectField id={fieldId('tax.mode')} label="Mode" value={form.taxMode} onChange={(event) => updateForm({ taxMode: event.target.value === 'inclusive' ? 'inclusive' : 'exclusive' })}>
                      <option value="exclusive">{ts(taxModeLabels.exclusive)}</option>
                      <option value="inclusive">{ts(taxModeLabels.inclusive)}</option>
                    </SelectField>
                    <MoneyField id={fieldId('tax.ratePercent')} label="Taux de taxe" currency="%" help="De 0 à 100 %, jusqu’à quatre décimales." value={form.taxRate} error={errorFor('tax.ratePercent')} onChange={(event) => updateForm({ taxRate: event.target.value })} />
                  </div>
                </div>
              </div>
            </Card>
          </fieldset>
        </form>}
      </div>

      <aside className="v2-calc__aside" aria-labelledby={ids.preview}>
        <section className="v2-panel v2-calc__preview" data-testid="calculation-preview">
          <div className="v2-calc__preview-head">
            <h2 id={ids.preview}>{sameAsSaved ? <T m={"Calcul enregistré"} /> : <T m={"Aperçu du calcul"} />}</h2>
            {!sameAsSaved && live?.kind === 'ok' && <Badge tone="draft"><T>Non enregistré</T></Badge>}
          </div>
          {facts
            ? <>
              <p className="v2-calc__price" data-testid="calculated-gross"><Money minor={facts.result.grossMinor} currency={facts.currency} /></p>
              <p className="v2-calc__price-meta"><T m={"Prix TTC · hors taxe {0} · taxe {1}"} v0={<Money minor={facts.result.netMinor} currency={facts.currency} />} v1={<Money minor={facts.result.taxMinor} currency={facts.currency} />} /></p>
              <DraftBreakdown {...facts} />
              {facts.result.belowValuationBasis && <Alert tone="warning" live="off" title="Sous la base de valorisation"><T>Le résultat hors taxe est inférieur à la base or + façon + frais. Ce n’est pas une perte constatée : la base est une valorisation de vente, pas un coût d’achat. Un accusé de réception sera exigé avant toute approbation.</T></Alert>}
              {!sameAsSaved && current && <p className="v2-calc__compare"><T m={"Brouillon enregistré : {0} ({1})."} v0={<Money minor={current.result.grossMinor} currency={isV2(current) ? current.sellingCurrency : CALCULATED_PRICING_CURRENCY} />} v1={<T>{draftRevisionLabel(current.revision)}</T>} /></p>}
            </>
            : <EmptyState title={live?.kind === 'invalid' ? 'Calcul impossible' : 'Calcul incomplet'} icon="coins" headingLevel={3} className="v2-calc__preview-empty">
              <T>{currency === null ? 'Le calcul n’est pas modifiable ici.' : live?.kind === 'invalid' ? 'Vérifiez les éléments signalés.' : notReady ? 'Il apparaît dès que le mode, le cours et, si besoin, la source de taux sont choisis. Il se met à jour à chaque changement.' : 'Complétez le poids, la façon et la méthode pour voir le prix calculé.'}</T>
            </EmptyState>}
          <p className="v2-calc__preview-note"><Icon name="info" size={16} /><T>Seule la valeur de l’or est convertie. Le calcul n’arrondit qu’une fois, à la fin ; le hors taxe est ensuite déduit du TTC arrondi.</T></p>
        </section>
        {currency !== null && <div className="v2-calc__save">
          {errorFor('result') && <p className="v2-calc__error" id={fieldId('result')} tabIndex={-1} role="alert"><T>{errorFor('result')}</T></p>}
          {/* Shown as disabled until the basis is chosen and the fields read, with the V2 Button atom's
              aria-disabled state (v2/Button.tsx, manager-v2.css .v2-button[aria-disabled]): it keeps its focus and its
              hint, and activating it only reveals and focuses the field errors (save() sends nothing). */}
          {saveButton('calc-save')}
          {dirty && <Button variant="ghost" onClick={() => { setForm(baseline.form); setBasis(baseline.basis); setChecked(false); setServerErrors({}) }}><T>Revenir au brouillon enregistré</T></Button>}
          <p className="v2-calc__save-note" id={`${ids.inputs}-note`}><T>{SAVE_HINTS[saveBlock ?? 'ready']}</T></p>
        </div>}
      </aside>
    </div>

    {/* On a tablet, the price and the save button stay at the bottom of the screen while the retailer types. */}
    {currency !== null && <div className="v2-calc__bar">
      <p><span className="v2-calc__bar-label">{sameAsSaved ? <T>Calcul enregistré · TTC, arrondi</T> : <T>Aperçu du calcul · TTC, arrondi · non enregistré</T>}</span>
        <strong className="v2-calc__bar-price">{facts ? <Money minor={facts.result.grossMinor} currency={facts.currency} /> : <T>Calcul incomplet</T>}</strong></p>
      {saveButton('calc-save-bar')}
    </div>}

    {readiness && <div className="v2-calc__readiness">
      <p className="v2-sr-only" role="status" data-testid="readiness-status">{refreshing ? <T m={"Mise à jour de la préparation à l’approbation…"} /> : readinessState === 'updated' ? <T m={"Préparation à l’approbation mise à jour."} /> : readinessState === 'stale' ? <T m={"Préparation à l’approbation périmée : rechargez la page pour l’actualiser."} /> : ''}</p>
      {refreshing && <p className="v2-calc__readiness-status" aria-hidden="true"><T>Mise à jour de la préparation à l’approbation…</T></p>}
      {readinessState === 'stale' && !refreshing && <Alert tone="warning" live="off" title="Préparation à l’approbation périmée"><T>L’état enregistré a peut-être changé depuis cette évaluation, qui n’est pas recalculée tant que des saisies peuvent être en cours. Rechargez la page pour l’actualiser.</T></Alert>}
      <ReadinessActionsProvider value={readinessActions}><div aria-busy={refreshing || undefined}>{readiness}</div></ReadinessActionsProvider>
    </div>}

    <section className="v2-panel v2-calc__history" aria-labelledby={ids.history}>
      <h2 id={ids.history}><T>Historique des brouillons</T></h2>
      <p><T>Chaque enregistrement est une révision conservée telle quelle, avec son cours, son taux et son auteur.</T></p>
      {drafts.length === 0
        ? <EmptyState title="Aucun brouillon enregistré" icon="coins" headingLevel={3}><T>L’historique commencera au premier enregistrement.</T></EmptyState>
        : <ol className="v2-calc__history-list">{[...drafts].reverse().map((draft) => <li key={draft.id} className="v2-calc__history-item" data-engine={isV2(draft) ? 'v2' : 'v1'}>
          <p className="v2-calc__history-title"><T>{draftRevisionLabel(draft.revision)}</T> · <strong><Money minor={draft.result.grossMinor} currency={isV2(draft) ? draft.sellingCurrency : CALCULATED_PRICING_CURRENCY} /></strong> {draft.supersededAt === null ? <Badge tone="published"><T>Actuel</T></Badge> : <span><T m={"Remplacé le {0}"} v0={<time dateTime={draft.supersededAt}><Ltr>{instant(draft.supersededAt)}</Ltr></time>} /></span>}</p>
          <p className="v2-calc__history-meta"><T m={"Enregistré le {0} · {1}"} v0={<time dateTime={draft.createdAt}><Ltr>{instant(draft.createdAt)}</Ltr></time>} v1={<Content>{draft.createdBy.label}</Content>} /></p>
          <p className="v2-calc__history-meta">{isV2(draft)
            ? <T m={"Cours n° {0} · or {1} carats · {2} par gramme{3}"} v0={draft.bindings.quote.quoteId} v1={draft.bindings.quote.karat} v2={<PerGram amount={draft.bindings.quote.amountPerGram} currency={draft.bindings.quote.currency} />} v3={draft.bindings.rateEntry ? <>{' '}<T m={"· taux n° {0}"} v0={draft.bindings.rateEntry.rateEntryId} /></> : ''} />
            : <T m={"Cours n° {0} · or {1} carats · {2} par gramme{3}"} v0={draft.quote.quoteId} v1={draft.quote.karat} v2={<PerGram amount={draft.quote.usdPerGram} currency={CALCULATED_PRICING_CURRENCY} />} v3={<>{' '}<T m={"· ancienne méthode"} /></>} />}
          {draft.result.belowValuationBasis && <> · <Badge tone="error"><T>Sous la base de valorisation</T></Badge></>}</p>
        </li>)}</ol>}
    </section>

    <Dialog
      open={pending !== null}
      onClose={stay}
      title="Quitter sans enregistrer ?"
      description="Les éléments modifiés ici ne sont pas enregistrés. Le brouillon enregistré ne change pas."
      actions={<><Button onClick={stay}><T>Rester sur la page</T></Button><Button variant="danger" onClick={() => {
        const leave = pending
        stay()
        if (leave?.kind === 'link') router.push(leave.href)
        else leave?.run()
      }}><T>Quitter sans enregistrer</T></Button></>}
    />
  </div>
}

function ChargeRow({ index, charge, currency, errorFor, onChange, onRemove }: { index: number; charge: ChargeForm; currency: string; errorFor: (field: string) => string | undefined; onChange: (patch: Partial<ChargeForm>) => void; onRemove: () => void }) {
  const ts = useTs()
  const field = (name: string) => `charges[${index}].${name}`
  const number = index + 1
  return <li className="v2-calc__charge">
    <fieldset>
      <legend><T m={"Frais {0}"} v0={number} /></legend>
      <div className="v2-calc__grid">
        <SelectField id={fieldId(field('category'))} label="Nature du frais" value={charge.category} error={errorFor(field('category'))} onChange={(event) => onChange({ category: event.target.value })}>
          <option value="" disabled>{ts('Choisir…')}</option>
          {chargeCategories.map((category) => <option key={category} value={category}>{ts(chargeCategoryLabels[category])}</option>)}
        </SelectField>
        <MoneyField id={fieldId(field('amount'))} label="Montant" currency={currency} help="Jusqu’à deux décimales." value={charge.amount} error={errorFor(field('amount'))} onChange={(event) => onChange({ amount: event.target.value })} />
      </div>
      <SelectField id={fieldId(field('identity'))} label="Identité du frais" value={charge.identityKind} error={errorFor(field('identity'))} onChange={(event) => onChange({ identityKind: event.target.value === 'service' ? 'service' : 'invoice_line' })}>
        <option value="invoice_line">{ts('Ligne de facture fournisseur')}</option>
        <option value="service">{ts('Service interne (identifiant)')}</option>
      </SelectField>
      {charge.identityKind === 'invoice_line'
        ? <div className="v2-calc__grid v2-calc__grid--three">
          <TextField ltr id={fieldId(field('identity.supplierId'))} label="Fournisseur" value={charge.supplierId} error={errorFor(field('identity.supplierId'))} onChange={(event) => onChange({ supplierId: event.target.value })} />
          <TextField ltr id={fieldId(field('identity.invoiceId'))} label="Facture" value={charge.invoiceId} error={errorFor(field('identity.invoiceId'))} onChange={(event) => onChange({ invoiceId: event.target.value })} />
          <TextField ltr id={fieldId(field('identity.lineId'))} label="Ligne" value={charge.lineId} error={errorFor(field('identity.lineId'))} onChange={(event) => onChange({ lineId: event.target.value })} />
        </div>
        : <div className="v2-calc__service">
          <TextField ltr id={fieldId(field('identity.serviceId'))} label="Identifiant du service" help="Format UUID." value={charge.serviceId} error={errorFor(field('identity.serviceId'))} onChange={(event) => onChange({ serviceId: event.target.value })} />
          <Button onClick={() => onChange({ serviceId: newServiceId() })}><T m={"Générer{0}"} v0={<span className="v2-sr-only"> {' '}<T m={"un identifiant pour le frais {0}"} v0={number} /></span>} /></Button>
        </div>}
      <Button variant="ghost" onClick={onRemove}><T m={"Retirer{0}"} v0={<span className="v2-sr-only"> {' '}<T m={"le frais {0}"} v0={number} /></span>} /></Button>
    </fieldset>
  </li>
}
