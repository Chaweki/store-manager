'use client'

import { useId, useRef, useState, type FormEvent } from 'react'

import {
  ACTIVATION_AMOUNT_BASIS,
  ACTIVATION_STATEMENT_VERSION,
  activationOutcome,
  activationStatement,
  type ActivationOutcome,
  type ActivationRequest,
} from './calculated-price-activation-contract'
import { sellingFactsText, statementRate, taxModeLabel } from './calculated-price-approval-contract'
import type { ActivationTarget, ActivationTargetV2 } from './calculated-price-activation-state'
import { ACTIVATION_STATEMENT_VERSION_V2, activationOutcomeV2, activationStatementV2, type ActivationOutcomeV2 } from './calculated-price-activation-contract-v2'
import { APPROVAL_STALE_REASONS_ADDED_V2 } from './calculated-price-approval-contract-v2'
import { Money, PerGram, Rate } from './calculated/Amounts'
import { activationRequestV2 } from './calculated/decision-bodies'
import { useReadinessActions } from './readiness-actions'
import { Button } from './v2/Button'
import { Dialog } from './v2/Dialog'
import { Alert } from './v2/Feedback'
import { TextField } from './v2/Field'
import { Icon } from './v2/Icon'
import { Ltr } from './v2/Ltr'
import { DecisionPasswordField } from './CalculatedPriceApprovalAction'
import { CALCULATED_PRICING_CURRENCY } from '@/domain/calculated-pricing'
import type { Karat } from '@/domain/gold-quote'
import { QuoteInstant } from './QuoteInstant'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'
import { reauthRefusalOf } from './reauth-refusal'

// The owner's activation of the current draft's live, valid approval. One
// button opens an alert dialog with the amount put on sale (the calculation's
// gross) next to the price on sale, the approval and its binding, the
// approval's tax confirmation and the unvalidated-tax warning, pending edits,
// the full statement `calculated-activation-v1` and the owner's password.
//
// On submit the dialog re-authenticates the current session with the password
// (/manager/api/auth/reauth, which rotates the session), exactly as
// the approval dialog (CalculatedPriceApprovalAction.tsx) does, then sends the activation, which
// the route accepts only from a session signed in at most five minutes
// earlier, used for nothing else. The password never reaches the activation
// route and is cleared after each attempt.
//
// The activation writes a draft version and never publishes: the price
// goes on sale only through "Publier" on the product's page, which checks the
// approval again.

const credentialsError = { title: 'Connexion refusée', body: 'Vérifiez vos identifiants. Après 5 essais, le compte est verrouillé 15 minutes.' }
// The refusals the re-authentication identifies get their own words
// (reauth-refusal.ts); any other keeps the login form's words above.
const passwordError = { title: 'Mot de passe refusé', body: 'Rien n’a été activé. Vérifiez votre mot de passe, puis réessayez. Après 5 essais, le compte est verrouillé 15 minutes.' }
const sessionEndedError = { title: 'Session terminée', body: 'Votre session a pris fin : rien n’a été activé. Reconnectez-vous, puis recommencez.' }
const serviceError = { title: 'Connexion impossible pour le moment', body: 'Le service de connexion ne répond pas correctement. Réessayez dans un instant.' }
const networkError = { title: 'Connexion impossible pour le moment', body: 'La connexion réseau a échoué. Vérifiez votre accès à Internet et réessayez.' }

/** The answers that activated nothing, in the owner's words; each says nothing was activated or that the outcome is unknown. */
const refusalText: Record<Exclude<ActivationOutcomeV2['status'], 'activated'>, string> = {
  approval_changed: 'L’approbation de ce calcul a changé depuis l’affichage (remplacée ou corrigée) : rien n’a été activé. Rechargez la page pour voir l’approbation actuelle.',
  stale_draft: 'Le brouillon a été remplacé depuis l’affichage : rien n’a été activé. Rechargez la page pour examiner la révision actuelle.',
  quote_changed: 'Le cours de l’or lié à ce calcul a été remplacé : rien n’a été activé. Enregistrez un nouveau calcul avec le cours actuel, puis faites-le approuver.',
  reviews_changed: 'Un examen de chevauchement de ce calcul a changé depuis l’affichage : rien n’a été activé. Rechargez la page.',
  acknowledgement_changed: 'L’accusé de réception du prix sous la base ne correspond plus à l’affichage : rien n’a été activé. Rechargez la page.',
  selling_price_changed: 'Le prix en vente ou la publication du bijou a changé depuis l’affichage : rien n’a été activé. Rechargez la page.',
  product_changed: 'Le bijou a été modifié depuis l’affichage : rien n’a été activé. Rechargez la page avant d’activer.',
  statement_changed: 'L’énoncé d’activation a changé depuis l’affichage : rien n’a été activé. Rechargez la page pour lire l’énoncé actuel.',
  not_activatable: 'L’approbation de ce calcul n’est plus valable pour une activation : rien n’a été activé. Rechargez la page pour voir pourquoi.',
  reauthentication_required: 'Votre identité n’a pas pu être confirmée pour cette activation : rien n’a été activé. Saisissez à nouveau votre mot de passe.',
  invalid: 'Le serveur a refusé cette demande : rien n’a été activé.',
  not_found: 'Ce bijou n’existe plus : rien n’a été activé.',
  failed: 'Activation non confirmée : rechargez la page pour vérifier ce qui a été enregistré avant de réessayer.',
  // Engine v2's own reasons, written on the model of v1's.
  rate_changed: 'Le taux de change lié à ce calcul a été remplacé : rien n’a été activé. Enregistrez un nouveau calcul avec le taux actuel, puis faites-le approuver.',
  profile_changed: 'La source de taux de ce calcul a changé : rien n’a été activé. Enregistrez un nouveau calcul avec une source active, puis faites-le approuver.',
  store_rounding_changed: 'Les règles d’arrondi de la boutique ont changé : rien n’a été activé. Enregistrez un nouveau calcul avec le palier actuel, puis faites-le approuver.',
  engine_changed: 'La méthode de ce calcul n’est plus acceptée : rien n’a été activé. Enregistrez un nouveau calcul, puis faites-le approuver.',
}

/** The readiness section reacts to engine v2's reasons as to v1's « not activatable » (the state moved; reload). */
function readinessStatus(status: ActivationOutcomeV2['status']): ActivationOutcome['status'] {
  return (APPROVAL_STALE_REASONS_ADDED_V2 as readonly string[]).includes(status) ? 'not_activatable' : status as ActivationOutcome['status']
}

/** The statement of either engine, filled with the target's exact values. */
export function activationStatementOf(dialog: ActivationDialogTarget): readonly string[] {
  if (dialog.engine === 'v2') {
    const { target } = dialog
    return activationStatementV2({
      approvalId: target.approvalId, sellingCurrency: target.sellingCurrency, grossMinor: target.grossMinor, netMinor: target.netMinor, taxMinor: target.taxMinor,
      draftRevision: target.draftRevision, calculationDigest: target.calculationDigest, bindings: { quote: target.bindings.quote, rateEntry: target.bindings.rateEntry }, selling: target.replaced,
    })
  }
  const { target } = dialog
  return activationStatement({
    approvalId: target.approvalId, grossMinor: target.grossMinor, netMinor: target.netMinor, taxMinor: target.taxMinor, draftRevision: target.draftRevision,
    calculationDigest: target.calculationDigest, quoteId: target.quote.id, karat: target.quote.karat as Karat, selling: target.replaced,
  })
}

/** The request of either engine. */
export function activationRequestOf(dialog: ActivationDialogTarget): ActivationRequest {
  if (dialog.engine === 'v2') return activationRequestV2(dialog.target)
  const { target } = dialog
  return {
    approval: { id: target.approvalId, draftId: target.draftId, draftRevision: target.draftRevision, calculationDigest: target.calculationDigest, quote: { id: target.quote.id, revision: target.quote.revision } },
    amount: { basis: ACTIVATION_AMOUNT_BASIS, minor: target.grossMinor },
    replaced: target.replaced,
    latestVersion: { updatedAt: target.latestUpdatedAt },
    statementVersion: ACTIVATION_STATEMENT_VERSION,
  }
}

/** Engine v1 (statement v1, USD), or engine v2 (statement v2, any registry currency). */
export type ActivationDialogTarget =
  | ActivationDialogTargetBase & { readonly engine?: undefined; readonly target: ActivationTarget }
  | ActivationDialogTargetBase & {
    readonly engine: 'v2'
    readonly target: ActivationTargetV2
    /** Shown as « n° 14 · approuvée le 4 déc. 2026 », and when the calculation was saved. */
    readonly approvedAt: string
    readonly calculatedAt: string
  }

interface ActivationDialogTargetBase {
  readonly productId: number
  readonly ownerEmail: string
  /** "cours n° 12 · Or 18 carats · 61,2500 $US par gramme · révision 3, saisi le … (heure de Paris)". */
  readonly quoteText: string
  /** The product has unpublished edits; they stay in the draft and are published with the price. */
  readonly pendingEdits: boolean
}

async function postActivation(productId: number, request: ActivationRequest): Promise<ActivationOutcomeV2> {
  try {
    const response = await fetch(`/manager/api/products/${productId}/calculated-price-draft/activation`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
    const body: unknown = await response.json().catch(() => null)
    return request.statementVersion === ACTIVATION_STATEMENT_VERSION_V2 ? activationOutcomeV2(response.status, body) : activationOutcome(response.status, body)
  } catch {
    return { status: 'failed' }
  }
}

export function CalculatedPriceActivationAction({ dialog }: { dialog: ActivationDialogTarget }) {
  const ts = useTs()
  const actions = useReadinessActions()
  const ids = { password: useId(), problem: useId() }
  const { target } = dialog
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<{ title: string; body: string } | null>(null)
  const [status, setStatus] = useState('')
  /** Engine v2's rendering only: the last attempt's password was refused; the field says so until it changes. */
  const [passwordRefused, setPasswordRefused] = useState<'password' | 'other' | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  const statement = activationStatementOf(dialog)
  const currency = dialog.engine === 'v2' ? dialog.target.sellingCurrency : CALCULATED_PRICING_CURRENCY
  const problemRef = useRef<HTMLDivElement>(null)

  function start() {
    setError(undefined); setProblem(null); setStatus(''); setPasswordRefused(null)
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
    setProblem(null)
    setPasswordRefused(null)
    if (!password) {
      setError('Saisissez votre mot de passe.')
      passwordRef.current?.focus()
      return
    }
    setError(undefined)
    setBusy(true)
    // 1. The fresh re-authentication of this session (the authentication freshness rule); the account is the session's own (dialog.ownerEmail).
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
    // 2. The activation, from the session that re-authentication rotated in.
    const outcome = await postActivation(dialog.productId, activationRequestOf(dialog))
    setBusy(false)
    if (outcome.status === 'activated') {
      setOpen(false)
      setStatus(`Prix calculé activé en brouillon (activation n° ${outcome.id}). Il sera en vente après « Publier » sur la fiche du bijou ; le prix en vente n’a pas changé.${actions === null ? ' Rechargez la page pour voir l’activation.' : ''}`)
    } else {
      fail({ title: 'Rien n’a été activé', body: refusalText[outcome.status] }, outcome.status === 'reauthentication_required')
    }
    actions?.afterDecision(readinessStatus(outcome.status))
  }

  // The parts both renderings share. Engine v1 keeps its original frame exactly; engine v2 has its own
  // frame: the × in the header, the summary card, the plain section headings, the footer kept in view.
  const problemBlock = problem && <div id={ids.problem} ref={problemRef} tabIndex={-1} className="v2-approve__problem"><Alert tone="danger" title={problem.title}><T>{problem.body}</T></Alert></div>
  const amount = <Money minor={target.grossMinor} currency={currency} />
  const amountNote = <T m={"Montant mis en vente · TTC · hors taxe {0} · taxe {1}"} v0={<Money minor={target.netMinor} currency={currency} />} v1={<Money minor={target.taxMinor} currency={currency} />} />
  const current = <T m={"Prix actuel : {0}"} v0={<strong><T m={"{0} · reste inchangé jusqu’à la publication"} v0={sellingFactsText(target.replaced)} /></strong>} />
  const detailsTitle = <T m={"Détails de l’approbation {0}"} v0={<span className="v2-approve__details-hint"><T>numéros et date d’approbation</T></span>} />
  const bindingList = <dl className="v2-ready__binding v2-ready__binding--dialog">
    <div><dt><T>Approbation</T></dt><dd><T m={"n° {0} · brouillon n° {1}, révision {2}"} v0={target.approvalId} v1={target.draftId} v2={target.draftRevision} /></dd></div>
    <div><dt><T>Empreinte du calcul (SHA-256)</T></dt><dd><code className="v2-ready__digest">{target.calculationDigest}</code></dd></div>
    <div><dt><T>Cours lié</T></dt><dd><T>{dialog.quoteText}</T></dd></div>
  </dl>
  const pendingEdits = dialog.pendingEdits && <Alert tone="info" live="off" title="Modifications en attente"><T>Ce bijou a des modifications en attente ; elles restent dans le brouillon et seront publiées avec ce prix.</T></Alert>
  const paragraphs = statement.map((paragraph) => <p key={paragraph}><T>{paragraph}</T></p>)
  const account = <T m={"Compte : {0}"} v0={<strong><T>{dialog.ownerEmail}</T></strong>} />
  const onPasswordChange = () => { setError(undefined); setPasswordRefused(null) }
  const cancel = <Button onClick={() => { clearPassword(); setOpen(false) }} disabled={busy}><T>Annuler</T></Button>

  return <>
    <div className="v2-ready__action">
      <Button variant="primary" onClick={start} loading={actions?.locked ?? false}><T>Activer le prix calculé…</T></Button>
      <p className="v2-ready__action-status" role="status"><T>{status}</T></p>
    </div>
    <Dialog
      open={open}
      role="alertdialog"
      dismissible={!busy}
      onClose={() => { if (!busy) { clearPassword(); setOpen(false) } }}
      title="Activer le prix calculé, sans publier ?"
      description={dialog.engine === 'v2'
        ? 'L’activation met ce prix dans une nouvelle version en brouillon du bijou. Le prix en vente ne change qu’à la publication, qui vérifiera de nouveau l’approbation, le cours de l’or, le taux et l’arrondi.'
        : 'L’activation met ce prix dans une nouvelle version en brouillon du bijou. Le prix en vente ne change qu’à la publication, qui vérifiera de nouveau l’approbation et le cours de l’or.'}
      className={dialog.engine === 'v2' ? 'v2-cdlg' : 'v2-ready__dialog v2-approve__dialog'}
      closeButton={dialog.engine === 'v2'}
    >
      {dialog.engine === 'v2'
        ? <form noValidate onSubmit={(event) => void submit(event)} aria-describedby={problem ? ids.problem : undefined} className="v2-cdlg__form">
          <div className="v2-cdlg__body">
            {problemBlock}
            <section className="v2-cdlg__summary" aria-label={ts("Montant mis en vente et prix actuel")}>
              <p className="v2-cdlg__amount">{amount}</p>
              <p className="v2-cdlg__amount-note">{amountNote}</p>
              <ActivationFacts dialog={dialog} />
              <p className="v2-cdlg__selling">{current}</p>
            </section>
            <details className="v2-cdlg__details">
              <summary><Icon name="caret-right" size={14} className="v2-cdlg__caret" />{detailsTitle}</summary>
              {bindingList}
            </details>
            {pendingEdits}
            <section className="v2-cdlg__group" aria-label={ts("Énoncé de l’activation")}>
              <div className="v2-cdlg__group-head">
                <h3 className="v2-cdlg__heading"><T>Texte enregistré avec votre activation</T></h3>
                <p className="v2-cdlg__hint"><T>Lisez-le avant d’activer</T></p>
              </div>
              <blockquote className="v2-cdlg__statement" lang="fr" dir="ltr">{paragraphs}</blockquote>
            </section>
            <fieldset className="v2-cdlg__group">
              <legend className="v2-cdlg__heading"><T>Confirmez votre identité</T></legend>
              <p className="v2-cdlg__text">{account}</p>
              <DecisionPasswordField id={ids.password} inputRef={passwordRef} help="Chaque activation demande votre mot de passe ; il n’est pas conservé." onChange={onPasswordChange}
                error={error ? error : passwordRefused === 'password' ? 'Mot de passe refusé. Saisissez-le à nouveau.' : passwordRefused === 'other' ? 'Connexion refusée. Saisissez à nouveau votre mot de passe.' : undefined} />
            </fieldset>
          </div>
          <div className="v2-cdlg__footer">
            {cancel}
            <Button type="submit" variant="primary" icon="check-circle" loading={busy}><T>Activer sans publier</T></Button>
          </div>
        </form>
        : <form noValidate onSubmit={(event) => void submit(event)} aria-describedby={problem ? ids.problem : undefined}>
          {problemBlock}
          <section className="v2-approve__summary" aria-label={ts("Montant mis en vente et prix actuel")}>
            <p className="v2-approve__amount">{amount}</p>
            <p className="v2-approve__amount-note">{amountNote}</p>
            <p className="v2-approve__selling">{current}</p>
          </section>
          <details className="v2-approve__details">
            <summary>{detailsTitle}</summary>
            {bindingList}
          </details>
          <section className="v2-approve__tax" aria-label={ts("Confirmation fiscale de l’approbation")}>
            <p className="v2-ready__details-title"><T>Confirmation fiscale de l’approbation</T></p>
            <p className="v2-approve__readonly"><T m={"Mode {0}, taux de {1} %. Juridiction déclarée « {2} » — non validée. Pour la corriger : « Corriger l’approbation… », puis activez la nouvelle approbation."} v0={taxModeLabel(dialog.target.tax.mode)} v1={statementRate(dialog.target.tax.ratePercent)} v2={dialog.target.tax.statedJurisdiction} /></p>
            <Alert tone="warning" live="off" title="Taxe non validée juridiquement"><T>Cette confirmation n’établit aucune conformité fiscale. La vitrine affiche le montant sans mention de taxe.</T></Alert>
          </section>
          {pendingEdits}
          <section className="v2-approve__statement" aria-label={ts("Énoncé de l’activation")}>
            <p className="v2-ready__details-title"><T>Texte enregistré avec votre activation</T> <span className="v2-approve__details-hint"><T m={"Lisez-le avant d’activer · énoncé {0}"} v0={ACTIVATION_STATEMENT_VERSION} /></span></p>
            <blockquote className="v2-ready__statement" lang="fr">{paragraphs}</blockquote>
          </section>
          <fieldset className="v2-approve__identity">
            <legend><T>Confirmez votre identité</T></legend>
            <p className="v2-approve__readonly">{account}</p>
            <TextField ref={passwordRef} id={ids.password} label="Mot de passe" type="password" autoComplete="current-password" required error={error} help="Chaque activation demande votre mot de passe ; il n’est pas conservé." onChange={onPasswordChange} />
          </fieldset>
          <div className="v2-dialog__actions">
            {cancel}
            <Button type="submit" variant="primary" loading={busy}><T>Activer sans publier</T></Button>
          </div>
        </form>}
    </Dialog>
  </>
}

/**
 * The approval, the gold and the rate, and the calculation it comes from, in three columns, each with its icon
 * (the gold's coins instead of the rate's arrows when the gold is already in the selling currency).
 */
function ActivationFacts({ dialog }: { dialog: Extract<ActivationDialogTarget, { engine: 'v2' }> }) {
  const { target } = dialog
  const { quote, rateEntry, storeRules } = target.bindings
  return <dl className="v2-cdlg__facts">
    <div><dt><Icon name="check-circle" size={14} /><T>Approbation</T></dt><dd><T m={"n° {0} · approuvée le {1} · encore valable"} v0={target.approvalId} v1={<time dateTime={dialog.approvedAt}><Ltr><QuoteInstant iso={dialog.approvedAt} /></Ltr></time>} /></dd></div>
    <div><dt><Icon name={rateEntry ? 'arrows-left-right' : 'coins'} size={14} /><T>Or et taux</T></dt><dd>{rateEntry
      ? <T m={"Cours n° {0} ({1} carats) · {2} par gramme · taux n° {3} : {4}"} v0={quote.quoteId} v1={quote.karat} v2={<PerGram amount={quote.amountPerGram} currency={quote.currency} />} v3={rateEntry.rateEntryId} v4={<Rate rate={rateEntry.rate} base={rateEntry.base} quote={rateEntry.quote} />} />
      : <T m={"Cours n° {0} ({1} carats) · {2} par gramme"} v0={quote.quoteId} v1={quote.karat} v2={<PerGram amount={quote.amountPerGram} currency={quote.currency} />} />}</dd></div>
    <div><dt><Icon name="ruler" size={14} /><T>Calculé à partir de</T></dt><dd><T m={"Calcul enregistré le {0} · arrondi au multiple de {1}"} v0={<time dateTime={dialog.calculatedAt}><Ltr><QuoteInstant iso={dialog.calculatedAt} /></Ltr></time>} v1={<Money minor={storeRules.increment} currency={target.sellingCurrency} />} /></dd></div>
  </dl>
}
