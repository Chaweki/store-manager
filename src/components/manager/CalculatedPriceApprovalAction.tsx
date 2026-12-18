'use client'

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'

import {
  APPROVAL_STATEMENT_VERSION,
  STATED_JURISDICTION,
  approvalOutcome,
  approvalStatement,
  sellingFactsText,
  statementRate,
  taxModeLabel,
  type ApprovalOutcome,
  type ApprovalRequest,
} from './calculated-price-approval-contract'
import {
  APPROVAL_STALE_REASONS_ADDED_V2,
  approvalOutcomeV2,
  approvalStatementV2,
  type ApprovalOutcomeV2,
  type ApprovalStaleReasonAddedV2,
} from './calculated-price-approval-contract-v2'
import type { ApprovalBinding } from './calculated-price-readiness'
import { Money, PerGram, Rate } from './calculated/Amounts'
import { approvalRequestV2 } from './calculated/decision-bodies'
import { CALCULATED_PRICING_CURRENCY } from '@/domain/calculated-pricing'
import type { ApprovalBindingV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { Content } from './i18n/Content'
import { useReadinessActions } from './readiness-actions'
import { Button } from './v2/Button'
import { Checkbox } from './v2/Choice'
import { Dialog } from './v2/Dialog'
import { Alert } from './v2/Feedback'
import { TextField } from './v2/Field'
import { Icon } from './v2/Icon'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'
import { reauthRefusalOf } from './reauth-refusal'

// The control with which the owner approves the current calculated-price
// draft, inside the approval-readiness section. One button opens an alert
// dialog with the proposed price next to the selling price that stays in
// place, the exact binding, the bound reviews and acknowledgement, the tax
// confirmation (mode and rate read-only, the stated jurisdiction typed by the
// owner), the full statement `calculated-approval-v1` with its
// values, and the owner's password (the authentication freshness rule).
//
// On submit the dialog re-authenticates the current session with the password
// (/manager/api/auth/reauth): the sign-in lockout counts it, and the
// session is rotated, so the cookie names a session signed in just now. Then
// it sends the approval, which the route accepts only from a session signed in
// at most five minutes earlier, once. The password never reaches the approval
// route and is cleared from the field after each attempt.
//
// Nothing here publishes a product or changes a selling price; there is no
// publication, selling-price, withdrawal or bulk control.

/** LoginForm.tsx's texts: the same words for the same login. */
const credentialsError = { title: 'Connexion refusée', body: 'Vérifiez vos identifiants. Après 5 essais, le compte est verrouillé 15 minutes.' }
// The refusals the re-authentication identifies get their own words
// (reauth-refusal.ts); any other keeps the login form's words above.
const passwordError = { title: 'Mot de passe refusé', body: 'Rien n’a été approuvé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.' }
const sessionEndedError = { title: 'Session terminée', body: 'Votre session a pris fin : rien n’a été approuvé. Reconnectez-vous, puis recommencez.' }
const serviceError = { title: 'Connexion impossible pour le moment', body: 'Le service de connexion ne répond pas correctement. Réessayez dans un instant.' }
const networkError = { title: 'Connexion impossible pour le moment', body: 'La connexion réseau a échoué. Vérifiez votre accès à Internet et réessayez.' }

/** The answers that recorded nothing, in the owner's words; each says nothing was recorded or that the outcome is unknown. */
const refusalText: Record<Exclude<ApprovalOutcomeV2['status'], 'recorded'>, string> = {
  stale_draft: 'Le brouillon a été remplacé depuis l’affichage : rien n’a été approuvé. Rechargez la page pour examiner la révision actuelle.',
  quote_changed: 'Le cours de l’or lié à ce calcul a été remplacé : rien n’a été approuvé. Ce calcul ne peut plus être approuvé ; enregistrez un nouveau calcul avec le cours actuel.',
  reviews_changed: 'Un examen de chevauchement de ce calcul a changé depuis l’affichage : rien n’a été approuvé. Rechargez la page pour voir les examens actuels.',
  acknowledgement_changed: 'L’accusé de réception du prix sous la base ne correspond plus à l’affichage : rien n’a été approuvé. Rechargez la page.',
  selling_price_changed: 'Le prix de vente ou la publication du bijou a changé depuis l’affichage : rien n’a été approuvé. Rechargez la page pour voir le prix de vente actuel.',
  conflict: 'Une autre approbation de ce brouillon a été enregistrée entre-temps : rien n’a été approuvé. Rechargez la page pour la voir.',
  statement_changed: 'L’énoncé d’approbation a changé depuis l’affichage : rien n’a été approuvé. Rechargez la page pour lire l’énoncé actuel.',
  not_approvable: 'Ce calcul n’est plus prêt pour l’approbation : rien n’a été approuvé. Rechargez la page pour voir les points à lever.',
  reauthentication_required: 'Votre identité n’a pas pu être confirmée pour cette approbation : rien n’a été approuvé. Saisissez à nouveau votre mot de passe.',
  invalid: 'Le serveur a refusé cette demande : rien n’a été approuvé.',
  not_found: 'Ce bijou n’existe plus : rien n’a été approuvé.',
  failed: 'Approbation non confirmée : rechargez la page pour vérifier ce qui a été enregistré avant de réessayer.',
  // Engine v2's own reasons, written on the model of v1's.
  rate_changed: 'Le taux de change lié à ce calcul a été remplacé : rien n’a été approuvé. Enregistrez un nouveau calcul avec le taux actuel.',
  profile_changed: 'La source de taux de ce calcul a changé : rien n’a été approuvé. Enregistrez un nouveau calcul avec une source active.',
  store_rounding_changed: 'Les règles d’arrondi de la boutique ont changé : rien n’a été approuvé. Enregistrez un nouveau calcul avec le palier actuel.',
  engine_changed: 'La méthode de ce calcul n’est plus acceptée : rien n’a été approuvé. Enregistrez un nouveau calcul.',
}

/** The dialog's own field messages, in one object so that the catalogue reads them. */
const FIELD_TEXT = {
  jurisdiction: 'Saisissez un code pays ISO de deux lettres majuscules, par exemple AE.',
  confirmation: 'Cochez la confirmation du mode de taxe, du taux de taxe et de la juridiction déclarée.',
} as const

export const TAX_CONFIRMATION_ERROR = FIELD_TEXT.confirmation

interface ApprovalTargetBase {
  readonly productId: number
  /** The signed-in owner's e-mail: shown, not editable; the password is re-entered for it. */
  readonly ownerEmail: string
  /** "cours n° 12 · Or 18 carats · 61,2500 $US par gramme · révision 3". */
  readonly quoteText: string
  /** True when a live approval of this draft exists and would be superseded. */
  readonly reapproval: boolean
}

/** Engine v1 (statement v1, USD), or engine v2 (statement v2, any registry currency). */
export type ApprovalTarget =
  | ApprovalTargetBase & { readonly engine?: undefined; readonly binding: ApprovalBinding }
  | ApprovalTargetBase & { readonly engine: 'v2'; readonly binding: ApprovalBindingV2 }

/** The readiness section reacts to engine v2's reasons as to v1's « not approvable » (the state moved; reload). */
function readinessStatus(status: ApprovalOutcomeV2['status']): ApprovalOutcome['status'] {
  return (APPROVAL_STALE_REASONS_ADDED_V2 as readonly string[]).includes(status) ? 'not_approvable' : status as Exclude<ApprovalOutcome['status'], ApprovalStaleReasonAddedV2>
}

/** The statement the owner reads: v1's (with « … » until a jurisdiction is typed), or v2's once it is (v2 refuses a placeholder). */
function statementOf(target: ApprovalTarget, jurisdiction: string): readonly string[] | null {
  const valid = STATED_JURISDICTION.test(jurisdiction)
  if (target.engine === 'v2') {
    if (!valid) return null
    const { binding } = target
    try {
      return approvalStatementV2({
        sellingCurrency: binding.sellingCurrency, grossMinor: binding.approved.grossMinor, netMinor: binding.approved.netMinor, taxMinor: binding.approved.taxMinor,
        draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest, bindings: binding.bindings,
        taxMode: binding.tax.mode, taxRatePercent: binding.tax.ratePercent, statedJurisdiction: jurisdiction,
        basisAcknowledgementId: binding.basisAcknowledgementId, selling: binding.sellingPrice,
      })
    } catch {
      return null
    }
  }
  const { binding } = target
  return approvalStatement({
    grossMinor: binding.approved.grossMinor, netMinor: binding.approved.netMinor, taxMinor: binding.approved.taxMinor,
    draftRevision: binding.calculation.draftRevision, calculationDigest: binding.calculation.calculationDigest, quoteId: binding.calculation.quote.id, karat: binding.calculation.quote.karat,
    taxMode: binding.tax.mode, taxRatePercent: binding.tax.ratePercent, statedJurisdiction: valid ? jurisdiction : '…',
    basisAcknowledgementId: binding.basisAcknowledgementId, selling: binding.sellingPrice,
  })
}

/** The request of either engine; the check-box label is never part of it. */
export function approvalRequestOf(target: ApprovalTarget, jurisdiction: string): ApprovalRequest | ReturnType<typeof approvalRequestV2> {
  if (target.engine === 'v2') return approvalRequestV2(target.binding, jurisdiction)
  const { binding } = target
  return {
    calculation: binding.calculation, approved: binding.approved,
    tax: { mode: binding.tax.mode, ratePercent: binding.tax.ratePercent, statedJurisdiction: jurisdiction, confirmed: true },
    overlapReviewIds: binding.overlapReviewIds, basisAcknowledgementId: binding.basisAcknowledgementId, sellingPrice: binding.sellingPrice,
    expectedApprovalId: binding.expectedApprovalId, statementVersion: APPROVAL_STATEMENT_VERSION,
  }
}

/**
 * The pricing basis of a v2 calculation, in three columns, each with its icon (the navigation's: « Cours de
 * l’or », « Taux de change », « Arrondi des prix »). A calculation with the gold already in the selling currency has
 * no rate column (no rate entry, no source).
 */
function BasisFacts({ binding }: { binding: ApprovalBindingV2 }) {
  const { quote, profile, rateEntry, storeRules } = binding.bindings
  const currency = binding.sellingCurrency
  return <dl className="v2-cdlg__facts">
    <div><dt><Icon name="coins" size={14} /><T>Or</T></dt><dd><T m={"Cours n° {0} · {1} par gramme · {2} carats"} v0={quote.quoteId} v1={<PerGram amount={quote.amountPerGram} currency={quote.currency} />} v2={quote.karat} /></dd></div>
    {rateEntry && profile && <div><dt><Icon name="arrows-left-right" size={14} /><T>Taux de change</T></dt><dd><T m={"Taux n° {0} : {1} · {2}"} v0={rateEntry.rateEntryId} v1={<Rate rate={rateEntry.rate} base={rateEntry.base} quote={rateEntry.quote} />} v2={<Content>{profile.label}</Content>} /></dd></div>}
    <div><dt><Icon name="ruler" size={14} /><T>Arrondi</T></dt><dd><T m={"Multiple de {0}"} v0={<Money minor={storeRules.increment} currency={currency} />} /></dd></div>
  </dl>
}

/**
 * Engine v2 only: the password of an approval or an activation, with the reveal button of the
 * reference dialogs (ReferenceParts.tsx PasswordField: same name in both states, aria-pressed, same classes). It stays
 * uncontrolled, so the dialog still reads and empties it through `inputRef` after each attempt.
 */
export function DecisionPasswordField({ id, inputRef, error, help, onChange }: { id: string; inputRef: RefObject<HTMLInputElement | null>; error?: string; help: string; onChange: () => void }) {
  const ts = useTs()
  const [shown, setShown] = useState(false)
  const messageId = `${id}-message`
  return <div className="v2-field v2-ref__password" data-invalid={error ? '' : undefined}>
    <div className="v2-field__label-row"><label className="v2-field__label" htmlFor={id}><T>Mot de passe</T></label></div>
    <div className="v2-field__box">
      <input ref={inputRef} id={id} type={shown ? 'text' : 'password'} autoComplete="current-password" required dir="ltr" spellCheck={false}
        className="v2-field__input" aria-invalid={error ? true : undefined} aria-describedby={messageId} onChange={onChange} />
      <button type="button" className="v2-ref__reveal" aria-label={ts('Afficher le mot de passe')} aria-pressed={shown} onClick={() => setShown((value) => !value)}>
        <Icon name={shown ? 'eye-slash' : 'eye'} size={18} />
      </button>
    </div>
    {error
      ? <p className="v2-field__help" id={messageId}><Icon name="warning-circle" size={14} /><T>{error}</T></p>
      : <p className="v2-field__help" id={messageId}><T>{help}</T></p>}
  </div>
}

type Errors = Partial<Record<'jurisdiction' | 'confirmation' | 'password', string>>

async function postApproval(productId: number, request: ApprovalRequest | ReturnType<typeof approvalRequestV2>): Promise<ApprovalOutcomeV2> {
  try {
    const response = await fetch(`/manager/api/products/${productId}/calculated-price-draft/approval`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
    const body: unknown = await response.json().catch(() => null)
    return 'engine' in request ? approvalOutcomeV2(response.status, body) : approvalOutcome(response.status, body)
  } catch {
    return { status: 'failed' }
  }
}

/**
 * The approval control. `children` is the server-rendered block of the
 * current approval state; it stays mounted when the refresh after a recorded
 * approval renders the record, so focus moves to the record instead of
 * falling to the page (the below-basis acknowledgement's pattern).
 *
 * While the draft's live approval is valid (`approved`), the control is
 * "Corriger l’approbation…": the same
 * dialog, fresh sign-in and guards record a new approval of the same
 * calculation that supersedes the live one, which stays in the
 * history. It publishes nothing and changes no selling price.
 */
export function CalculatedPriceApprovalAction({ target, approved, children }: { target: ApprovalTarget; approved: boolean; children?: ReactNode }) {
  const ts = useTs()
  const actions = useReadinessActions()
  const ids = { jurisdiction: useId(), confirmation: useId(), password: useId(), problem: useId() }
  const { binding } = target
  const [open, setOpen] = useState(false)
  const [jurisdiction, setJurisdiction] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ title: string; body: string } | null>(null)
  const [status, setStatus] = useState('')
  const [statusHint, setStatusHint] = useState('')
  /** Engine v2's rendering only: the last attempt's password was refused; the field says so until it changes. */
  const [passwordRefused, setPasswordRefused] = useState<'password' | 'other' | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const awaitingRecord = useRef(false)
  const recordRef = useRef<HTMLDivElement>(null)
  // After a correction the draft stays approved: the new live approval's id is what changes.
  const liveApproval = approved ? binding.expectedApprovalId : null
  useEffect(() => {
    // Only after this owner's own approval has been rendered by the refresh; a page load never takes focus.
    if (!approved || !awaitingRecord.current) return
    awaitingRecord.current = false
    recordRef.current?.focus()
  }, [approved, liveApproval])

  const statement = statementOf(target, jurisdiction)
  const currency = target.engine === 'v2' ? target.binding.sellingCurrency : CALCULATED_PRICING_CURRENCY
  const problemRef = useRef<HTMLDivElement>(null)

  function start() {
    setJurisdiction(''); setConfirmed(false); setErrors({}); setProblem(null); setStatus(''); setStatusHint(''); setPasswordRefused(null)
    if (passwordRef.current) passwordRef.current.value = ''
    setOpen(true)
  }

  function clearPassword() {
    if (passwordRef.current) passwordRef.current.value = ''
  }

  /** The alert leads the dialog and takes focus, unless the password is in question (it is then emptied and focused). */
  function fail(text: { title: string; body: string }, focusPassword: boolean) {
    setProblem(text)
    if (focusPassword) passwordRef.current?.focus()
    else requestAnimationFrame(() => problemRef.current?.focus())
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const password = passwordRef.current?.value ?? ''
    const found: Errors = {}
    if (!STATED_JURISDICTION.test(jurisdiction)) found.jurisdiction = FIELD_TEXT.jurisdiction
    if (!confirmed) found.confirmation = TAX_CONFIRMATION_ERROR
    if (!password) found.password = 'Saisissez votre mot de passe.'
    setErrors(found)
    setProblem(null)
    setPasswordRefused(null)
    const first = (['jurisdiction', 'confirmation', 'password'] as const).find((field) => found[field])
    if (first) {
      document.getElementById(ids[first])?.focus()
      return
    }
    setBusy(true)
    // 1. The fresh re-authentication of this session (the account is the session's own: target.ownerEmail).
    let login: Response
    try {
      login = await fetch('/manager/api/auth/reauth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ password }) })
    } catch {
      clearPassword(); setBusy(false)
      fail(networkError, true)
      return
    }
    clearPassword()
    if (login.status === 401 || login.status === 403) {
      const refusal = await reauthRefusalOf(login)
      setBusy(false)
      if (refusal === 'session_ended') { fail(sessionEndedError, false); return }
      setPasswordRefused(refusal === 'password' ? 'password' : 'other')
      fail(refusal === 'password' ? passwordError : credentialsError, true)
      return
    }
    if (!login.ok) { setBusy(false); fail(serviceError, false); return }
    // 2. The approval, from the session that re-authentication rotated in.
    const outcome = await postApproval(target.productId, approvalRequestOf(target, jurisdiction))
    setBusy(false)
    if (outcome.status === 'recorded') {
      setOpen(false)
      // The status and, outside the editor where nothing refreshes the section, a reload hint: two catalogued texts.
      setStatus(approved
        ? `Approbation corrigée pour la révision ${binding.calculation.draftRevision} : l’approbation n° ${binding.expectedApprovalId} reste dans l’historique. Rien n’est publié ; le prix de vente n’a pas changé.`
        : `Prix calculé approuvé pour la révision ${binding.calculation.draftRevision}, sans publication ; le prix de vente n’a pas changé.`)
      setStatusHint(actions === null ? 'Rechargez la page pour voir l’approbation.' : '')
    } else {
      fail({ title: 'Rien n’a été approuvé', body: refusalText[outcome.status] }, outcome.status === 'reauthentication_required')
    }
    const effect = actions?.afterDecision(readinessStatus(outcome.status))
    // Focus follows the record only when this answer starts the refresh that renders it.
    awaitingRecord.current = outcome.status === 'recorded' && effect === 'refresh'
  }

  // The parts both renderings share. Engine v1 keeps its original frame exactly; engine v2 has its own
  // frame: the × in the header, the summary card, the plain section headings, the footer kept in view.
  const problemBlock = problem && <div id={ids.problem} ref={problemRef} tabIndex={-1} className="v2-approve__problem"><Alert tone="danger" title={problem.title}><T>{problem.body}</T></Alert></div>
  const amount = <Money minor={binding.approved.grossMinor} currency={currency} />
  const amountNote = <T m={"Prix TTC · hors taxe {0} · taxe {1}"} v0={<Money minor={binding.approved.netMinor} currency={currency} />} v1={<Money minor={binding.approved.taxMinor} currency={currency} />} />
  const selling = <T m={"Prix de vente : {0}"} v0={<strong><T m={"reste en place — {0}"} v0={sellingFactsText(binding.sellingPrice)} /></strong>} />
  const detailsTitle = <T m={"Détails du calcul {0}"} v0={<span className="v2-approve__details-hint"><T>numéros, examens liés</T></span>} />
  const bindingList = <dl className="v2-ready__binding v2-ready__binding--dialog">
    <div><dt><T>Brouillon</T></dt><dd><T m={"n° {0} · révision {1}"} v0={binding.calculation.draftId} v1={binding.calculation.draftRevision} /></dd></div>
    <div><dt><T>Empreinte du calcul (SHA-256)</T></dt><dd><code className="v2-ready__digest">{binding.calculation.calculationDigest}</code></dd></div>
    <div><dt><T>Cours lié</T></dt><dd><T>{target.quoteText}</T></dd></div>
    <div><dt><T>Examens liés</T></dt><dd><T>{binding.overlapReviewIds.length}</T> {binding.overlapReviewIds.length > 1 ? <T m={"examens liés"} /> : <T m={"examen lié"} />} (n° <T>{binding.overlapReviewIds.join(', ')}</T>)</dd></div>
    {binding.basisAcknowledgementId !== null && <div><dt><T>Accusé de réception</T></dt><dd><T m={"n° {0} (prix inférieur à la base de valorisation)"} v0={binding.basisAcknowledgementId} /></dd></div>}
    {target.reapproval && binding.expectedApprovalId !== null && <div><dt><T>Remplace</T></dt><dd><T m={"l’approbation n° {0}, qui reste dans l’historique"} v0={binding.expectedApprovalId} /></dd></div>}
  </dl>
  const taxText = <T m={"Mode et taux de taxe de ce calcul : {0}. Pour les changer, modifiez le calcul et enregistrez-le de nouveau."} v0={<strong><T>{taxModeLabel(binding.tax.mode)}</T>, <T>{statementRate(binding.tax.ratePercent)}</T> %</strong>} />
  const jurisdictionField = (className?: string) => <TextField className={className} ltr id={ids.jurisdiction} label="Juridiction déclarée (code pays ISO, ex. AE)" help="Deux lettres majuscules (ISO 3166-1 alpha-2). Juridiction déclarée par le propriétaire — non validée : seul le format est vérifié." autoComplete="off" spellCheck={false} maxLength={2} required value={jurisdiction} error={errors.jurisdiction} onChange={(event) => { setJurisdiction(event.target.value); setErrors((current) => ({ ...current, jurisdiction: undefined })) }} />
  const confirmationField = <>
    {/* Shown only; never sent or hashed (the request carries `tax.confirmed: true`). */}
    <Checkbox id={ids.confirmation} label={<T>Je confirme le mode de taxe, le taux de taxe et la juridiction déclarée pour ce calcul</T>} checked={confirmed} aria-invalid={errors.confirmation ? true : undefined} aria-describedby={errors.confirmation ? `${ids.confirmation}-error` : undefined} onChange={(event) => { setConfirmed(event.currentTarget.checked); setErrors((current) => ({ ...current, confirmation: undefined })) }} />
    {errors.confirmation && <p className="v2-calc__error" id={`${ids.confirmation}-error`}><T>{errors.confirmation}</T></p>}
  </>
  const taxWarning = <Alert tone="warning" live="off" title="Taxe non validée juridiquement"><T>Cette confirmation n’établit aucune conformité fiscale : c’est la déclaration du propriétaire, pas une validation juridique.</T></Alert>
  const paragraphs = statement?.map((paragraph) => <p key={paragraph}><T>{paragraph}</T></p>)
  const pending = <T>Le texte complet s’affiche dès que la juridiction déclarée est saisie : il la contient.</T>
  const account = <T m={"Compte : {0}"} v0={<strong><T>{target.ownerEmail}</T></strong>} />
  const onPasswordChange = () => { setErrors((current) => ({ ...current, password: undefined })); setPasswordRefused(null) }
  const cancel = <Button onClick={() => { clearPassword(); setOpen(false) }} disabled={busy}><T>Annuler</T></Button>

  return <>
    {approved
      ? <div ref={recordRef} tabIndex={-1} role="group" aria-label={ts("Approbation enregistrée")} className="v2-ready__focus-target">{children}</div>
      : children}
    <div className="v2-ready__action">
      {/* The label inline in <T>, so that the catalogue reads it and an Arabic page shows it in Arabic. */}
      <Button variant={approved ? 'secondary' : 'primary'} onClick={start} loading={actions?.locked ?? false}><T>{approved ? 'Corriger l’approbation…' : target.reapproval ? 'Approuver à nouveau…' : 'Approuver le prix calculé…'}</T></Button>
      <p className="v2-ready__action-status" role="status"><T>{status}</T>{statusHint && <> <T>{statusHint}</T></>}</p>
    </div>
    <Dialog
      open={open}
      role="alertdialog"
      dismissible={!busy}
      onClose={() => { if (!busy) { clearPassword(); setOpen(false) } }}
      title={approved ? 'Corriger l’approbation, sans publier ?' : 'Approuver le prix calculé, sans publier ?'}
      description={approved
        ? `Une nouvelle approbation de ce même calcul remplace l’approbation n° ${binding.expectedApprovalId}, qui reste dans l’historique. Elle ne publie rien et ne modifie pas le prix de vente.`
        : 'Pour ce brouillon, cette révision et ce calcul uniquement. L’approbation ne publie rien et ne modifie pas le prix de vente.'}
      className={target.engine === 'v2' ? 'v2-cdlg' : 'v2-ready__dialog v2-approve__dialog'}
      closeButton={target.engine === 'v2'}
    >
      {target.engine === 'v2'
        ? <form noValidate onSubmit={(event) => void submit(event)} aria-describedby={problem ? ids.problem : undefined} className="v2-cdlg__form">
          <div className="v2-cdlg__body">
            {problemBlock}
            <section className="v2-cdlg__summary" aria-label={ts("Prix proposé et prix de vente")}>
              <p className="v2-cdlg__amount">{amount}</p>
              <p className="v2-cdlg__amount-note">{amountNote}</p>
              <BasisFacts binding={target.binding} />
              <p className="v2-cdlg__selling">{selling}</p>
            </section>
            <details className="v2-cdlg__details">
              <summary><Icon name="caret-right" size={14} className="v2-cdlg__caret" />{detailsTitle}</summary>
              {bindingList}
            </details>
            <fieldset className="v2-cdlg__group">
              <legend className="v2-cdlg__heading"><T>Confirmation fiscale</T></legend>
              <p className="v2-cdlg__text">{taxText}</p>
              {jurisdictionField('v2-cdlg__jurisdiction')}
              {confirmationField}
              {taxWarning}
            </fieldset>
            <section className="v2-cdlg__group" aria-label={ts("Énoncé de l’approbation")}>
              <div className="v2-cdlg__group-head">
                <h3 className="v2-cdlg__heading"><T>Texte enregistré avec votre approbation</T></h3>
                <p className="v2-cdlg__hint"><T>Lisez-le avant d’approuver</T></p>
              </div>
              {statement
                ? <blockquote className="v2-cdlg__statement" lang="fr" dir="ltr">{paragraphs}</blockquote>
                : <p className="v2-cdlg__statement" data-testid="statement-pending">{pending}</p>}
            </section>
            <fieldset className="v2-cdlg__group">
              <legend className="v2-cdlg__heading"><T>Confirmez votre identité</T></legend>
              <p className="v2-cdlg__text">{account}</p>
              <DecisionPasswordField id={ids.password} inputRef={passwordRef} help="Chaque approbation demande votre mot de passe ; il n’est pas conservé." onChange={onPasswordChange}
                error={errors.password ? errors.password : passwordRefused === 'password' ? 'Mot de passe refusé. Saisissez-le à nouveau.' : passwordRefused === 'other' ? 'Connexion refusée. Saisissez à nouveau votre mot de passe.' : undefined} />
            </fieldset>
          </div>
          <div className="v2-cdlg__footer">
            {cancel}
            <Button type="submit" variant="primary" icon="check-circle" loading={busy}><T>Approuver sans publier</T></Button>
          </div>
        </form>
        : <form noValidate onSubmit={(event) => void submit(event)} aria-describedby={problem ? ids.problem : undefined}>
          {problemBlock}
          <section className="v2-approve__summary" aria-label={ts("Prix proposé et prix de vente")}>
            <p className="v2-approve__amount">{amount}</p>
            <p className="v2-approve__amount-note">{amountNote}</p>
            <p className="v2-approve__selling">{selling}</p>
          </section>
          <details className="v2-approve__details">
            <summary>{detailsTitle}</summary>
            {bindingList}
          </details>
          <fieldset className="v2-approve__tax">
            <legend><T>Confirmation fiscale</T></legend>
            <p className="v2-approve__readonly">{taxText}</p>
            {jurisdictionField()}
            {confirmationField}
            {taxWarning}
          </fieldset>
          <section className="v2-approve__statement" aria-label={ts("Énoncé de l’approbation")}>
            <p className="v2-ready__details-title"><T>Texte enregistré avec votre approbation</T> <span className="v2-approve__details-hint"><T m={"Lisez-le avant d’approuver · énoncé {0}"} v0={APPROVAL_STATEMENT_VERSION} /></span></p>
            {statement
              ? <blockquote className="v2-ready__statement" lang="fr">{paragraphs}</blockquote>
              : <p className="v2-approve__readonly" data-testid="statement-pending">{pending}</p>}
          </section>
          <fieldset className="v2-approve__identity">
            <legend><T>Confirmez votre identité</T></legend>
            <p className="v2-approve__readonly">{account}</p>
            <TextField ref={passwordRef} id={ids.password} label="Mot de passe" type="password" autoComplete="current-password" required error={errors.password} help="Chaque approbation demande votre mot de passe ; il n’est pas conservé." onChange={onPasswordChange} />
          </fieldset>
          <div className="v2-dialog__actions">
            {cancel}
            <Button type="submit" variant="primary" loading={busy}><T>Approuver sans publier</T></Button>
          </div>
        </form>}
    </Dialog>
  </>
}
