import { Fragment, type ReactNode } from 'react'

import { CALCULATED_PRICING_CURRENCY } from '@/domain/calculated-pricing'
import { parseSignedRationalText } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { add, multiply, rational, type Rational } from '@/domain/exact-rational'
import {
  isEngineV2Record,
  type CalculatedDraftRecordV2,
  type CalculatedPriceActivationEntry,
  type CalculatedPriceApprovalRecordV2,
} from '@/server/modules/calculated-prices/any-engine'
import type { AnyEngineReadiness, DraftReadinessV2, LineStateV2, ReadinessCheckIdV2, ReadinessCheckV2, ReferenceStateV2 } from '@/server/modules/calculated-prices/readiness-v2'
import { CalculatedPriceActivationAction } from '../CalculatedPriceActivationAction'
import { CalculatedPriceApprovalAction } from '../CalculatedPriceApprovalAction'
import { BasisAcknowledgementAction, OverlapReviewAction, type OverlapReviewTarget } from '../CalculatedPriceDecisionActions'
import { NEW_CALCULATION, NOT_RECORDABLE, checkLabels, levelText, outcomeText, reviewStateNote, reviewStateText } from './readiness-text'
import { assessCalculatedPriceActivationV2, type ActivationNote, type ActivationState, type VersionPricing } from '../calculated-price-activation-state'
import type { SellingFacts } from '../calculated-price-approval-contract'
import { APPROVAL_STATEMENT_VERSION_V2, approvalStatementV2 } from '../calculated-price-approval-contract-v2'
import { chargeCategoryLabels, draftRevisionLabel, formatDecimalText } from '../calculated-price-draft-view'
import { onSaleApproval } from '../calculated-price-on-sale'
import type { ReadinessOutcome, SellingPrice } from '../calculated-price-readiness'
import {
  BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
  MAKING_IDENTITY_KEY,
  MAKING_LINE,
  basisAcknowledgementStatement,
  chargeDecisionText,
  makingScopeText,
  type OverlapReviewRecord,
} from '../calculated-price-review-contract'
import { Alert } from '../v2/Feedback'
import { Icon } from '../v2/Icon'
import { EmptyState } from '../v2/Layout'
import { Ltr } from '../v2/Ltr'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { ExactMoney, Money, PerGram, Rate, SellingNow } from './Amounts'
import { breakdownOfDraft } from './breakdown-facts'
import { DraftBreakdown } from './DraftBreakdown'
import { exactMoneyText, perGramText } from './money-text'
import type { StaleParts } from './CalculatedPriceDraftEditorV2'
import { FIRST_STEP, type LifecycleModel } from './PriceLifecycle'
import { StaleApprovalAside, StaleApprovalMain, staleReasonText } from './StaleApprovalNotice'
import { staleRecoveryOf } from './stale-recovery'
import { QuoteInstant } from '../QuoteInstant'
import { Colon } from '../i18n/Colon'

// The approval-readiness section for a history that holds engine v2 records, rendered on the server from the
// any-engine evaluator (readiness-v2.ts `assessAnyEngineReadiness`, the same reasons as the server's verdict). It
// follows engine v1's section (CalculatedPriceReadiness.tsx: verdict, blockers, overlap lines, below-basis
// acknowledgement, tax, approval, activation, breakdown, checks, technical details) with engine v2's facts: the quote in
// its own currency, the rate and its source, the store's rounding, and every amount in the selling currency through the
// shared formatters (money-text.ts). A stale approval's notice is shown at the top of the page, above the editor
// (`calculatedPageParts`), from the same evaluation.
// Nothing here writes: the controls post through their own routes, with engine v2's request bodies.

const checkLabelsV2: Record<ReadinessCheckIdV2, string> = {
  calculation_valid: checkLabels.calculation_valid,
  server_reproduction: checkLabels.server_reproduction,
  current_revision: checkLabels.current_revision,
  quote_current: checkLabels.quote_current,
  rate_current: 'Taux de change',
  profile_current: 'Source de taux',
  store_rounding: 'Arrondi des prix',
  store_currency: checkLabels.store_currency,
  engine_accepted: 'Méthode de calcul',
  selling_price: checkLabels.selling_price,
  making_overlap: checkLabels.making_overlap,
  valuation_basis: checkLabels.valuation_basis,
}

const activationNoteText: Record<ActivationNote, string> = {
  calculation_changed: 'Le calcul ou son approbation a changé depuis l’activation ; le prix en vente reste celui-ci jusqu’à une nouvelle activation publiée.',
  quote_replaced: 'Le cours de l’or de ce calcul a été remplacé depuis ; le prix en vente ne suit pas le cours.',
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count > 1 ? many : one}`
}

function instant(value: string): ReactNode {
  return <QuoteInstant iso={value} />
}

function taxModeText(mode: 'exclusive' | 'inclusive'): string {
  return mode === 'exclusive' ? 'hors taxe' : 'taxe comprise'
}

function rationalOf(text: string | null): Rational | null {
  return text === null ? null : parseSignedRationalText(text)
}

function minus(a: Rational, b: Rational): Rational {
  return add(a, multiply(b, rational(-1n)))
}

/** An exact evidence term in the selling currency, or its stored text when it cannot be read. */
function Exact({ text, currency }: { text: string; currency: RegistryCurrency }) {
  const value = rationalOf(text)
  return value ? <ExactMoney value={value} currency={currency} /> : <Ltr>{text}</Ltr>
}

/** French texts for the decision dialogs and the acknowledgement statement, which carry them as plain text. */
function frenchExact(text: string, currency: RegistryCurrency): string {
  const value = rationalOf(text)
  return value ? exactMoneyText(value, currency, 'fr').text : text
}

function quoteTextOf(draft: CalculatedDraftRecordV2): string {
  const { quote } = draft.bindings
  return `cours n° ${quote.quoteId} · or ${quote.karat} carats · ${perGramText(quote.amountPerGram, quote.currency, 'fr')} par gramme`
}

/** True while the server would record a decision for this draft (its own guards: reproduced, every binding current). */
function recordableOf(readiness: DraftReadinessV2): boolean {
  const pass = (id: ReadinessCheckIdV2) => readiness.checks.some((check) => check.id === id && check.outcome === 'satisfied')
  return readiness.verified && readiness.draft.supersededAt === null
    && (['quote_current', 'rate_current', 'profile_current', 'store_rounding', 'store_currency'] as const).every(pass)
}

// Each sentence in <T>, so that the catalogue reads it and an Arabic page shows it in Arabic.
function checkDetail(check: ReadinessCheckV2, readiness: DraftReadinessV2): ReactNode {
  const ok = check.outcome === 'satisfied'
  const direct = readiness.draft.mode === 'direct'
  switch (check.id) {
    case 'calculation_valid': return ok ? <T>Le moteur de calcul accepte les éléments enregistrés avec le cours lié.</T> : <T>Le moteur de calcul refuse les éléments enregistrés.</T>
    case 'server_reproduction': return ok ? <T>Le serveur a refait le calcul à partir des éléments, du cours, du taux et de l’arrondi enregistrés : même prix, mêmes valeurs exactes, même empreinte.</T> : <T>Le serveur ne peut pas refaire ce calcul, ou obtient un autre résultat que celui enregistré.</T>
    case 'current_revision': return ok ? <T>C’est le brouillon actuel du bijou à l’heure de l’évaluation.</T> : <T>Ce brouillon a été remplacé par une nouvelle révision.</T>
    case 'quote_current': return ok ? <T>Le cours lié est toujours actif à l’heure de l’évaluation.</T> : <T>Le cours lié a été remplacé, ou n’est plus actif.</T>
    case 'rate_current': return direct ? <T>Aucun taux : l’or est saisi dans la monnaie de vente.</T> : ok ? <T>Le taux lié est toujours le taux actif de sa source pour ces deux monnaies.</T> : <T>Le taux lié a été remplacé dans sa source, ou n’est plus actif.</T>
    case 'profile_current': return direct ? <T>Aucune source de taux : l’or est saisi dans la monnaie de vente.</T> : ok ? <T>La source de taux liée est toujours active.</T> : <T>La source de taux liée a été désactivée.</T>
    case 'store_rounding': return ok ? <T>Le palier d’arrondi de la boutique pour cette monnaie n’a pas changé depuis ce calcul.</T> : <T>Le palier d’arrondi de la boutique pour cette monnaie a changé depuis ce calcul.</T>
    case 'store_currency': return ok ? <T>La boutique vend dans la monnaie de ce calcul ; aucune conversion n’est appliquée.</T> : <T>La boutique vend dans une autre monnaie que celle de ce calcul. Un calcul enregistré n’est jamais converti.</T>
    case 'engine_accepted': return ok ? <T>La méthode de ce calcul est acceptée pour de nouvelles approbations.</T> : <T>Le Manager calcule désormais les prix avec une méthode plus récente.</T>
    case 'selling_price':
      if (check.outcome === 'blocked') return <T>Le prix de vente publié ne peut pas être lu : la comparaison est impossible.</T>
      if (ok) return <T>Bijou non publié : aucun prix de vente, et ce brouillon n’en crée pas.</T>
      return <T>Le prix de vente reste celui publié du bijou ; ni ce brouillon, ni cette évaluation, ni une approbation ne le modifient. Une approbation lie le prix de vente en vigueur, et devient périmée s’il change.</T>
    case 'making_overlap':
      if (!readiness.verified) return <T>Non vérifiable : le serveur n’a pas reproduit ce calcul, donc aucun examen enregistré pour lui ne peut être tenu pour applicable.</T>
      return check.outcome === 'recorded'
        ? <T>Chaque ligne a un examen enregistré pour cette révision et ce calcul, qui la résout. C’est une décision enregistrée, pas une approbation.</T>
        : <T>La façon et chaque frais détaillé doivent être examinés : l’approbation reste bloquée tant qu’une ligne n’est pas résolue.</T>
    case 'valuation_basis':
      if (!readiness.verified) return <T>Non vérifiable : le serveur n’a pas reproduit ce calcul, donc sa comparaison avec la base de valorisation ne peut pas être confirmée.</T>
      if (ok) return <T>Le hors-taxe exact est au moins égal à la base or + façon + frais.</T>
      if (check.outcome === 'recorded') return <T>Le hors-taxe exact est inférieur à la base de valorisation. L’accusé de réception du propriétaire est enregistré pour cette révision, ce calcul et ce cours. C’est une décision enregistrée, pas une approbation.</T>
      if (check.outcome === 'owner_decision') return <T>Le hors-taxe exact est inférieur à la base de valorisation. Un accusé de réception du propriétaire, lié à cette révision et à ce calcul, est exigé avant toute approbation.</T>
      return <T>L’accusé de réception enregistré pour ce brouillon ne s’applique plus : préparez un nouveau brouillon.</T>
  }
}

/** What would lift a blocker; null when the check does not block. */
function resolution(check: ReadinessCheckV2, readiness: DraftReadinessV2, recordable: boolean): ReactNode {
  if (check.outcome !== 'blocked' && check.outcome !== 'owner_decision') return null
  switch (check.id) {
    case 'calculation_valid':
    case 'server_reproduction': return <T>{NEW_CALCULATION}</T>
    case 'current_revision': return <T>impossible ; seule la révision actuelle pourra être présentée à une approbation.</T>
    case 'quote_current': return <T>préparer et enregistrer un calcul avec le cours actuel (nouvelle révision).</T>
    case 'rate_current': return <T>préparer un nouveau brouillon avec le taux actif de la source, ou une autre source active.</T>
    case 'profile_current': return <T>préparer un nouveau brouillon avec une source de taux active.</T>
    case 'store_rounding': return <T>préparer un nouveau brouillon : il suit le palier d’arrondi actuel.</T>
    case 'store_currency': return <T>préparer un nouveau brouillon dans la monnaie de vente de la boutique.</T>
    case 'engine_accepted': return <T>préparer un nouveau brouillon : il utilise la méthode actuelle.</T>
    case 'selling_price': return <T>vérifier le prix de vente publié du bijou.</T>
    case 'making_overlap':
      if (!readiness.verified) return <T>{NEW_CALCULATION}</T>
      return <T>{`examiner chaque ligne ci-dessous : déclarer le contenu de la façon, puis constater pour chaque frais s’il en est distinct, s’il y est compris ou compris en partie, avec une pièce justificative et un motif. Un frais compris se corrige par une nouvelle révision du calcul.${recordable ? '' : ` ${NOT_RECORDABLE}`}`}</T>
    case 'valuation_basis':
      if (!readiness.verified || check.outcome === 'blocked') return <T>{NEW_CALCULATION}</T>
      return <T>{`enregistrer l’accusé de réception du propriétaire ci-dessous, pour cette révision et ce calcul.${recordable ? '' : ` ${NOT_RECORDABLE}`}`}</T>
  }
}

// ---- Overlap lines (engine v1's rules, on the draft's canonical inputs) -------------------------------------------------

function lineTitle(draft: CalculatedDraftRecordV2, line: LineStateV2): string {
  if (line.line === MAKING_LINE) return 'Façon'
  const charge = draft.inputs.charges[line.line - 1]
  return `Frais ${line.line} · ${charge ? chargeCategoryLabels[charge.category] : '—'}`
}

function lineIdentity(draft: CalculatedDraftRecordV2, line: LineStateV2): string {
  if (line.line === MAKING_LINE) return 'Façon du bijou (aucune identité de frais)'
  const identity = draft.inputs.charges[line.line - 1]?.identity
  if (!identity) return ''
  return identity.kind === 'invoice_line'
    ? `Facture fournisseur · ${identity.supplierId} · facture ${identity.invoiceId} · ligne ${identity.lineId}`
    : `Service interne · ${identity.serviceId}`
}

/** The line's amount in the interface's format. */
function LineAmount({ draft, line }: { draft: CalculatedDraftRecordV2; line: LineStateV2 }) {
  const currency = draft.sellingCurrency
  if (line.line !== MAKING_LINE) {
    const charge = draft.inputs.charges[line.line - 1]
    const value = charge ? rationalOf(charge.amount) : null
    return value ? <ExactMoney value={value} currency={currency} /> : <Ltr>{charge?.amount ?? ''}</Ltr>
  }
  const cost = <Exact text={draft.evidence.makingCost} currency={currency} />
  const making = draft.inputs.making
  if (making.kind === 'fixed') return <T m={"{0} · montant fixe"} v0={cost} />
  return <T m={"{0} · {1} par gramme net × {2} g"} v0={cost} v1={<PerGram amount={making.amountPerGram} currency={currency} />} v2={<Ltr>{formatDecimalText(draft.inputs.netWeightGrams)}</Ltr>} />
}

/** The same amount as French text, for the review dialog (which carries it as text). */
function lineAmountText(draft: CalculatedDraftRecordV2, line: LineStateV2): string {
  const currency = draft.sellingCurrency
  if (line.line !== MAKING_LINE) return frenchExact(draft.inputs.charges[line.line - 1]?.amount ?? '', currency)
  const cost = frenchExact(draft.evidence.makingCost, currency)
  const making = draft.inputs.making
  if (making.kind === 'fixed') return `${cost} · montant fixe`
  return `${cost} · ${perGramText(making.amountPerGram, currency, 'fr')} par gramme net × ${formatDecimalText(draft.inputs.netWeightGrams)} g`
}

/** The recorded decision; for specified services, each included charge is its own catalogued text (« frais 2 »). */
function decisionText(review: OverlapReviewRecord, lines: readonly LineStateV2[]): ReactNode {
  if (review.review.kind === 'charge') return <T>{chargeDecisionText[review.review.decision].title}</T>
  const scope = makingScopeText[review.review.makingScope].title
  if (review.review.makingScope !== 'specified') return <T>{scope}</T>
  const keys = new Set(review.review.makingIncludedKeys)
  const included = lines.filter((line) => line.line !== MAKING_LINE && line.identityKey !== null && keys.has(line.identityKey))
  if (!included.length) return <T>{scope + ' : aucun des frais détaillés de ce calcul'}</T>
  return <><T>{scope}</T><Colon />{included.map((each, index) => <Fragment key={each.line}>{index > 0 && ', '}<T>{`frais ${each.line}`}</T></Fragment>)}</>
}

function reviewTarget(readiness: DraftReadinessV2, line: LineStateV2, productId: number): OverlapReviewTarget | null {
  const { draft } = readiness
  const identityKey = line.line === MAKING_LINE ? MAKING_IDENTITY_KEY : line.identityKey
  if (!identityKey) return null
  return {
    productId,
    calculation: { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: { id: draft.bindings.quote.quoteId, revision: draft.bindings.quote.revision } },
    quoteText: quoteTextOf(draft),
    line: line.line,
    identityKey,
    name: line.line === MAKING_LINE ? 'la façon' : `le frais ${line.line}`,
    ofName: line.line === MAKING_LINE ? 'de la façon' : `du frais ${line.line}`,
    title: lineTitle(draft, line),
    amount: lineAmountText(draft, line),
    identity: lineIdentity(draft, line),
    expectedReviewId: line.live?.id ?? null,
    charges: line.line === MAKING_LINE
      ? readiness.lines.flatMap((each) => each.line !== MAKING_LINE && each.identityKey ? [{ line: each.line, identityKey: each.identityKey, title: lineTitle(draft, each) }] : [])
      : [],
  }
}

function ReviewRecord({ line, lines }: { line: LineStateV2; lines: readonly LineStateV2[] }) {
  const review = line.live
  return <div className="v2-ready__review-record" data-testid="review-record">
    {review && <dl>
      <div><dt><T>Décision</T></dt><dd>{decisionText(review, lines)}</dd></div>
      <div><dt><T>Pièce justificative</T></dt><dd className="v2-ready__free-text"><T>{review.evidenceReference}</T></dd></div>
      <div><dt><T>Motif</T></dt><dd className="v2-ready__free-text"><Content>{review.reason}</Content></dd></div>
      <div><dt><T>Enregistré</T></dt><dd><T m={"Examen n° {0}, le {1} · {2}"} v0={review.id} v1={<time dateTime={review.reviewedAt}><Ltr>{instant(review.reviewedAt)}</Ltr></time>} v2={<Content>{review.reviewedBy.label}</Content>} /></dd></div>
    </dl>}
    {reviewStateNote[line.review] && <p className="v2-ready__check-text"><T>{reviewStateNote[line.review]}</T></p>}
  </div>
}

// ---- Below the valuation basis ----------------------------------------------------------------------------------------

function BelowBasis({ readiness, productId, recordable }: { readiness: DraftReadinessV2; productId: number; recordable: boolean }) {
  const { draft, acknowledgementRecord } = readiness
  const currency = draft.sellingCurrency
  const basis = rationalOf(draft.evidence.valuationBasis)
  const net = rationalOf(draft.evidence.exactNet)
  if (!basis || !net) return null
  const shortfall = minus(basis, net)
  const statement = basisAcknowledgementStatement({
    draftRevision: draft.revision, calculationDigest: draft.digest, quoteId: draft.bindings.quote.quoteId,
    exactNet: exactMoneyText(net, currency, 'fr').text, shortfall: exactMoneyText(shortfall, currency, 'fr').text, valuationBasis: exactMoneyText(basis, currency, 'fr').text,
  })
  const stranded = !acknowledgementRecord && readiness.checks.some((check) => check.id === 'valuation_basis' && check.outcome === 'blocked')
  const body = acknowledgementRecord
    ? <div className="v2-ready__recorded" data-testid="acknowledgement-record">
      <p className="v2-ready__check-title"><span><T>Accusé de réception enregistré</T></span> <span className="v2-ready__outcome"><T>Décision enregistrée</T></span></p>
      <p className="v2-ready__check-text"><T m={"Accusé de réception n° {0}, le {1} · {2} · énoncé {3}. Il ne vaut que pour cette révision, ce calcul et ce cours ; il n’approuve ni ne publie aucun prix."} v0={acknowledgementRecord.id} v1={<time dateTime={acknowledgementRecord.acknowledgedAt}><Ltr>{instant(acknowledgementRecord.acknowledgedAt)}</Ltr></time>} v2={<Content>{acknowledgementRecord.acknowledgedBy.label}</Content>} v3={acknowledgementRecord.statementVersion} /></p>
      <blockquote className="v2-ready__statement" lang="fr">{statement.map((paragraph) => <p key={paragraph}><T>{paragraph}</T></p>)}</blockquote>
    </div>
    : stranded
      ? <p className="v2-ready__note"><T>L’accusé de réception enregistré pour ce brouillon ne s’applique plus : préparez un nouveau brouillon.</T></p>
      : <>
        <p><T>Un accusé de réception explicite du propriétaire est exigé avant toute approbation future. Il ne vaut que pour ce bijou, ce brouillon, cette révision, ce calcul et ce cours, dont les identifiants et l’empreinte figurent aussi dans les détails techniques ci-dessous. Une nouvelle révision, un autre calcul ou un autre cours en exigera un nouveau.</T></p>
        {!recordable && <p className="v2-ready__note"><T>{NOT_RECORDABLE}</T></p>}
      </>
  const { quote } = draft.bindings
  const calculation = { draftId: draft.id, draftRevision: draft.revision, calculationDigest: draft.digest, quote: { id: quote.quoteId, revision: quote.revision } }
  return <section className="v2-ready__block" aria-labelledby={`ready-basis-${draft.id}`} data-testid="readiness-below-basis">
    <h3 id={`ready-basis-${draft.id}`}><T>Sous la base de valorisation</T></h3>
    <Alert tone="warning" live="off" title="Prix inférieur à la base de valorisation">
      <T m={"Le hors-taxe exact ({0}) est inférieur de {1} à la base or + façon + frais ({2}), comparés exactement, avant arrondi. Ce n’est pas une perte constatée : la base est une valorisation de vente, pas un coût d’achat."} v0={<ExactMoney value={net} currency={currency} />} v1={<ExactMoney value={shortfall} currency={currency} />} v2={<ExactMoney value={basis} currency={currency} />} /></Alert>
    {!recordable || stranded ? body : <BasisAcknowledgementAction key={`basis-acknowledgement-${draft.id}`} recorded={acknowledgementRecord !== null} target={{
      productId, calculation, quoteText: quoteTextOf(draft), statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION, statement,
      request: {
        engine: draft.pricingEngine,
        calculation: { ...calculation, quote: { id: quote.quoteId, revision: quote.revision, karat: quote.karat, currency: quote.currency, amountPerGram: quote.amountPerGram } },
        valuationBasis: draft.evidence.valuationBasis, exactNet: draft.evidence.exactNet, statementVersion: BASIS_ACKNOWLEDGEMENT_STATEMENT_VERSION,
      },
    }}>{body}</BasisAcknowledgementAction>}
  </section>
}

// ---- Approval and activation ------------------------------------------------------------------------------------------

/** The recorded statement v2, rebuilt from the approval's own values (the evaluator checks its stored digest). */
function recordedStatement(live: CalculatedPriceApprovalRecordV2): readonly string[] | null {
  try {
    return approvalStatementV2({
      sellingCurrency: live.sellingCurrency, grossMinor: live.approved.grossMinor, netMinor: live.approved.netMinor, taxMinor: live.approved.taxMinor,
      draftRevision: live.draftRevision, calculationDigest: live.calculationDigest, bindings: live.bindings,
      taxMode: live.tax.mode, taxRatePercent: live.tax.ratePercent, statedJurisdiction: live.tax.statedJurisdiction,
      basisAcknowledgementId: live.basisAcknowledgementId, selling: live.selling,
    })
  } catch {
    return null
  }
}

function ApprovalSlot({ readiness, productId, ownerEmail, sellingFacts, onSale }: { readiness: DraftReadinessV2; productId: number; ownerEmail: string | null; sellingFacts: SellingFacts | null; onSale: boolean }) {
  const { draft, approval } = readiness
  const live = approval.live
  const stale = approval.state === 'stale' && !onSale
  const statement = live ? recordedStatement(live) : null
  const body = <>
    {live
      ? <div className="v2-ready__recorded" data-testid="approval-record" data-approval={approval.state}>
        <p className="v2-ready__check-title"><span>{stale ? <T m={"Approbation périmée"} /> : onSale ? <T m={"Prix calculé approuvé, activé et en vente"} /> : <T m={"Prix calculé approuvé, non publié"} />}</span> <span className="v2-ready__outcome">{stale ? <T m={"Périmée"} /> : onSale ? <T m={"En vente"} /> : <T m={"Approuvé"} />}</span></p>
        <p className="v2-ready__check-text"><T m={"Approbation n° {0}, le {1} · {2} · énoncé {3} · {4} taxe comprise. Juridiction déclarée par le propriétaire — non validée : « {5} »."} v0={live.id} v1={<time dateTime={live.approvedAt}><Ltr>{instant(live.approvedAt)}</Ltr></time>} v2={<Content>{live.approvedBy.label}</Content>} v3={live.statementVersion} v4={<Money minor={live.approved.grossMinor} currency={live.sellingCurrency} />} v5={<Content>{live.tax.statedJurisdiction}</Content>} /></p>
        {/* The statement is the text approved, rebuilt from the approval's own values and checked against
            its digest, so it stays as it was (« bijou non publié » after a later publication). This line says so; the
            current price on sale is the note below. */}
        {statement && <p className="v2-ready__check-text" data-testid="approval-statement-caption"><T m={"Énoncé tel qu’approuvé le {0} : il décrit le bijou à ce moment-là et ne change plus. Le prix en vente aujourd’hui est indiqué ci-dessous."} v0={<time dateTime={live.approvedAt}><Ltr>{instant(live.approvedAt)}</Ltr></time>} /></p>}
        {statement && <blockquote className="v2-ready__statement" lang="fr">{statement.map((paragraph) => <p key={paragraph}><T>{paragraph}</T></p>)}</blockquote>}
      </div>
      : <p><T>Aucune approbation n’est enregistrée pour cette révision.</T></p>}
    <p className="v2-ready__note"><T m={"Le prix de vente reste {0}. Une approbation ne publie aucun prix et ne modifie pas le prix de vente : la publication reste une opération distincte."} v0={<SellingNow facts={sellingFacts} />} /></p>
    {approval.state !== 'approved' && !approval.binding && !onSale && <p className="v2-ready__note" data-testid="approval-unavailable"><T>L’approbation sera possible quand tous les points ci-dessus seront levés.</T></p>}
  </>
  if (onSale) return <>
    {body}
    <div data-testid="approval-on-sale">
      <Alert tone="info" live="off" title="Prix calculé déjà approuvé, activé et en vente">
        <T>Aucune nouvelle approbation n’est nécessaire : ce prix calculé est celui du bijou publié. Une nouvelle révision du calcul, un nouveau cours de l’or pour ce titre ou un examen modifié demandera de nouveau l’approbation.</T>
      </Alert>
    </div>
  </>
  if (!approval.binding || !ownerEmail) return body
  return <CalculatedPriceApprovalAction key={`approval-${draft.id}`} approved={approval.state === 'approved'} target={{ engine: 'v2', productId, ownerEmail, binding: approval.binding, quoteText: quoteTextOf(draft), reapproval: live !== null }}>{body}</CalculatedPriceApprovalAction>
}

function ActivationAmount({ activation }: { activation: CalculatedPriceActivationEntry }) {
  return <Money minor={activation.amountMinor} currency={isEngineV2Record(activation) ? activation.pricingCurrency : CALCULATED_PRICING_CURRENCY} />
}

function ActivationStateText({ state }: { state: ActivationState }) {
  switch (state.kind) {
    case 'none': return <T>Aucun prix calculé activé.</T>
    case 'draft': return <T m={"Activé — non publié : {0} (activation n° {1}, approbation n° {2}). Il sera en vente après « Publier » sur la fiche du bijou."} v0={<ActivationAmount activation={state.activation} />} v1={state.activation.id} v2={state.activation.approvalId} />
    case 'draft_refused': return <T m={"Activé — publication refusée : {0} (activation n° {1}). L’approbation n° {2} ne vaut plus : {3}."} v0={<ActivationAmount activation={state.activation} />} v1={state.activation.id} v2={state.activation.approvalId}
      v3={state.reasons.map((reason, index) => <span key={reason}>{index > 0 && ' ; '}<T>{reason === 'approval_replaced' ? 'l’approbation a été remplacée ou corrigée' : staleReasonText(reason)}</T></span>)} />
    case 'on_sale': return <T m={"En vente — prix calculé : {0} (activation n° {1}, approbation n° {2}){3}."} v0={<ActivationAmount activation={state.activation} />} v1={state.activation.id} v2={state.activation.approvalId} v3={state.pending ? <T>; une autre version du prix attend la publication</T> : ''} />
  }
}

function ActivationSlot({ readiness, productId, ownerEmail, sellingFacts, activation, pendingEdits, quoteCreatedAt }: {
  readiness: DraftReadinessV2; productId: number; ownerEmail: string | null; sellingFacts: SellingFacts | null
  activation: ReturnType<typeof assessCalculatedPriceActivationV2>; pendingEdits: boolean; quoteCreatedAt: string | null
}) {
  const { draft } = readiness
  const { state, target } = activation
  const live = readiness.approval.live
  return <section className="v2-ready__block" aria-labelledby={`ready-activation-${draft.id}`} data-testid="readiness-activation" data-activation={state.kind}>
    <h3 id={`ready-activation-${draft.id}`}><T>Prix de vente et activation</T></h3>
    <p><T>L’activation met le prix calculé approuvé dans une nouvelle version en brouillon du bijou, et demande votre mot de passe. Le prix en vente ne change qu’à la publication, qui vérifie de nouveau l’approbation, le cours, le taux et l’arrondi.</T></p>
    <span id={`ready-prices-${draft.id}`} hidden><T>Prix en vente et prix calculé</T></span>
    <dl className="v2-ready__states" data-testid="activation-states" aria-labelledby={`ready-prices-${draft.id}`}>
      <div data-state="selling"><dt><T>Prix en vente</T></dt><dd><SellingNow facts={sellingFacts} /></dd></div>
      <div data-state="activation" data-activation={state.kind}><dt><T>État du prix calculé</T></dt><dd><ActivationStateText state={state} /></dd></div>
    </dl>
    {state.kind === 'on_sale' && state.notes.length > 0 && <ul className="v2-ready__stale" data-testid="activation-notes">{state.notes.map((note) => <li key={note} data-note={note}><T>{activationNoteText[note]}</T></li>)}</ul>}
    {state.kind === 'draft' && <p className="v2-ready__note"><T m={"{0} : la publication met ce prix en vente et vérifie de nouveau l’approbation."} v0={<a href={`/manager/${productId}`}><T>Publier depuis la fiche du bijou</T></a>} /></p>}
    {state.kind === 'draft_refused' && <p className="v2-ready__note" data-testid="activation-refused"><T>Pour mettre un prix calculé en vente, approuvez à nouveau le calcul actuel puis activez-le, ou revenez au prix fixe ou personnalisé dans l’éditeur.</T></p>}
    {target && ownerEmail && live
      ? <CalculatedPriceActivationAction key={`activation-${target.approvalId}`} dialog={{
        engine: 'v2', productId, ownerEmail, target, pendingEdits, approvedAt: live.approvedAt, calculatedAt: draft.createdAt,
        quoteText: `${quoteTextOf(draft)}${quoteCreatedAt ? `, saisi le ${instant(quoteCreatedAt)}` : ''}`,
      }} />
      : !target && state.kind === 'none' && <p className="v2-ready__note" data-testid="activation-unavailable"><T>L’activation sera possible quand le prix calculé de la révision actuelle sera approuvé.</T></p>}
  </section>
}

// ---- The calculation --------------------------------------------------------------------------------------------------

function Signed({ minor, currency }: { minor: bigint; currency: RegistryCurrency }) {
  if (minor === 0n) return <T>Aucun écart</T>
  return <Ltr className="v2-num">{minor > 0n ? '+' : '−'}<Money minor={minor < 0n ? -minor : minor} currency={currency} /></Ltr>
}

function Comparison({ draft, selling }: { draft: CalculatedDraftRecordV2; selling: SellingPrice }) {
  const currency = draft.sellingCurrency
  return <dl className="v2-ready__compare" aria-labelledby={`ready-proposal-${draft.id}`}>
    <div><dt><T>Prix calculé proposé</T></dt><dd><T m={"{0} taxe comprise · {1} hors taxe"} v0={<strong><Money minor={draft.result.grossMinor} currency={currency} /></strong>} v1={<Money minor={draft.result.netMinor} currency={currency} />} /></dd></div>
    <div><dt><T>Écart</T></dt><dd>{selling.state !== 'published'
      ? <T m={"Aucun prix de vente à comparer."} />
      : selling.currency === currency
        ? <T m={"{0} (prix calculé taxe comprise − prix de vente)"} v0={<Signed minor={BigInt(draft.result.grossMinor) - BigInt(selling.minor)} currency={currency} />} />
        : <T m={"Non comparé : le prix de vente est en {0} et aucune conversion n’est autorisée."} v0={selling.currency} />}</dd></div>
  </dl>
}

// ---- The section ------------------------------------------------------------------------------------------------------

function Assessment({ readiness, productId, selling, sellingFacts, ownerEmail, activation, pendingEdits, quoteCreatedAt }: {
  readiness: DraftReadinessV2; productId: number; selling: SellingPrice; sellingFacts: SellingFacts | null; ownerEmail: string | null
  activation: ReturnType<typeof assessCalculatedPriceActivationV2>; pendingEdits: boolean
  quoteCreatedAt: string | null
}) {
  const { draft, level, checks, approval, lines } = readiness
  const recordable = recordableOf(readiness)
  const blockers = checks.filter((check) => check.outcome === 'blocked' || check.outcome === 'owner_decision')
  const count = (outcome: ReadinessOutcome) => checks.filter((check) => check.outcome === outcome).length
  const verdict = levelText[level]
  const onSale = onSaleApproval(approval, activation)
  return <>
    <div className={`v2-ready__verdict v2-ready__verdict--${level}`} data-testid="readiness-level" data-level={level}>
      <Icon name={verdict.icon} size={24} className="v2-ready__verdict-icon" />
      <div>
        <p className="v2-ready__verdict-title"><T>{verdict.title}</T></p>
        <p className="v2-ready__verdict-text"><T m={"{0}. {1} Une approbation ne publie rien."} v0={[plural(count('blocked'), 'point bloquant', 'points bloquants'), plural(count('owner_decision'), 'décision du propriétaire', 'décisions du propriétaire'), plural(count('recorded'), 'décision enregistrée', 'décisions enregistrées'), plural(count('warning'), 'avertissement', 'avertissements')].map((text, index) => <Fragment key={text}>{index > 0 && ' · '}<T>{text}</T></Fragment>)}
          v1={onSale ? <T m={"Approuvé, activé et en vente : ce prix calculé est celui du bijou publié."} /> : approval.state === 'approved' ? <T m={"Approuvé, non publié : la publication reste une opération distincte."} /> : approval.state === 'stale' ? <T>Approbation périmée : elle ne vaut plus pour ce calcul.</T> : <T>Non approuvé.</T>} /></p>
        <p className="v2-ready__subject" data-testid="readiness-subject"><T m={"Évaluation de la {0} du brouillon, enregistrée le {1}."} v0={draftRevisionLabel(draft.revision).toLowerCase()} v1={<time dateTime={draft.createdAt}><Ltr>{instant(draft.createdAt)}</Ltr></time>} /></p>
      </div>
    </div>

    <section className="v2-ready__block" aria-labelledby={`ready-blockers-${draft.id}`}>
      <h3 id={`ready-blockers-${draft.id}`}><T>Points bloquant l’approbation</T></h3>
      {blockers.length === 0
        ? <p><T>Aucun point bloquant ni décision en attente. Cela ne vaut pas approbation.</T></p>
        : <ul className="v2-ready__blockers" data-testid="readiness-blockers">{blockers.map((check) => <li key={check.id} data-check={check.id} data-outcome={check.outcome}>
          <p className="v2-ready__check-title"><span><T>{checkLabelsV2[check.id]}</T></span> <span className="v2-ready__outcome"><T>{outcomeText[check.outcome].label}</T></span></p>
          <p className="v2-ready__check-text"><T m={"Pour lever ce point : {0}"} v0={resolution(check, readiness, recordable)} /></p>
        </li>)}</ul>}
    </section>

    <section className="v2-ready__block" aria-labelledby={`ready-overlap-${draft.id}`} data-testid="readiness-overlap">
      <h3 id={`ready-overlap-${draft.id}`}><T>Chevauchement avec la façon</T></h3>
      <p><T>Chaque ligne doit être examinée par le propriétaire, pour qu’aucun coût ne soit compté deux fois, par exemple un service déjà compris dans la façon. Un examen ne vaut que pour cette révision et ce calcul. Rien n’est retiré ni modifié automatiquement ; les indices ci-dessous sont des faits à examiner, jamais une conclusion.</T></p>
      {!recordable && <p className="v2-ready__note"><T>{NOT_RECORDABLE}</T></p>}
      <ol className="v2-ready__lines">{lines.map((line) => {
        const target = recordable ? reviewTarget(readiness, line, productId) : null
        return <li key={`${draft.id}-${line.line}`} className="v2-ready__line" data-line={line.line} data-review={line.review}>
          <p className="v2-ready__line-title"><T>{lineTitle(draft, line)}</T></p>
          <dl>
            <div><dt><T>Montant</T></dt><dd><LineAmount draft={draft} line={line} /></dd></div>
            <div><dt><T>Identité</T></dt><dd className="v2-ready__identity"><T>{lineIdentity(draft, line)}</T></dd></div>
            <div><dt><T>Examen</T></dt><dd className="v2-ready__review"><T>{reviewStateText[line.review]}</T></dd></div>
          </dl>
          <ReviewRecord line={line} lines={lines} />
          {target && <OverlapReviewAction target={target} />}
        </li>
      })}</ol>
    </section>

    {readiness.below && readiness.verified && <BelowBasis readiness={readiness} productId={productId} recordable={recordable} />}

    <section className="v2-ready__block" aria-labelledby={`ready-tax-${draft.id}`}>
      <h3 id={`ready-tax-${draft.id}`}><T>Validation fiscale</T></h3>
      <Alert tone="warning" live="off" title="Taxe non validée juridiquement">
        <T m={"Mode et taux saisis : {0}, {1} %. {2} L’approbation contient la confirmation explicite de ce mode, de ce taux et de la juridiction déclarée pour cette révision, y compris à 0 % ; cette confirmation ne vaut pas validation juridique. Aucune règle fiscale n’est validée : ce n’est pas, à lui seul, un blocage, et toute approbation affiche cet avertissement. Ce calcul ne prouve aucune conformité fiscale."} v0={taxModeText(draft.inputs.tax.mode)} v1={<Ltr>{formatDecimalText(draft.inputs.tax.ratePercent)}</Ltr>} v2={approval.state === 'approved' && approval.live ? <T m={"Juridiction déclarée par le propriétaire — non validée : « {0} » (approbation n° {1})."} v0={<Content>{approval.live.tax.statedJurisdiction}</Content>} v1={approval.live.id} /> : <T m={"Juridiction déclarée : aucune ; le propriétaire la déclare dans l’approbation."} />} /></Alert>
    </section>

    <section className="v2-ready__block" aria-labelledby={`ready-approval-${draft.id}`} data-testid="readiness-approval" data-approval={approval.state}>
      <h3 id={`ready-approval-${draft.id}`}><T>Approbation du prix calculé</T></h3>
      <p><T>L’approbation du propriétaire lie ce calcul exact : la révision, l’empreinte, le cours, le taux et sa source, l’arrondi, les examens, l’accusé de réception s’il est exigé, la confirmation fiscale et le prix de vente en vigueur. Elle demande votre mot de passe à chaque fois. Elle devient périmée si l’un d’eux change ; rien n’est alors supprimé.</T></p>
      <ApprovalSlot readiness={readiness} productId={productId} ownerEmail={ownerEmail} sellingFacts={sellingFacts} onSale={onSale} />
    </section>

    <ActivationSlot readiness={readiness} productId={productId} ownerEmail={ownerEmail} sellingFacts={sellingFacts} activation={activation} pendingEdits={pendingEdits} quoteCreatedAt={quoteCreatedAt} />

    <section className="v2-ready__block" aria-labelledby={`ready-breakdown-${draft.id}`}>
      <h3 id={`ready-breakdown-${draft.id}`}><T>Calcul évalué</T></h3>
      <span id={`ready-proposal-${draft.id}`} hidden><T>Prix de vente actuel et prix calculé proposé</T></span>
      <Comparison draft={draft} selling={selling} />
      <p><T m={"Valeurs exactes enregistrées avec le brouillon, en {0} ; seuls le hors-taxe et le prix taxe comprise sont arrondis. Un calcul enregistré n’est jamais converti."} v0={draft.sellingCurrency} /></p>
      <DraftBreakdown {...breakdownOfDraft(draft)} testId="readiness-breakdown" />
    </section>

    <section className="v2-ready__block" aria-labelledby={`ready-checks-${draft.id}`}>
      <h3 id={`ready-checks-${draft.id}`}><T>Vérifications</T></h3>
      <ul className="v2-ready__checks" data-testid="readiness-checks">{checks.map((check) => <li key={check.id} className={`v2-ready__check v2-ready__check--${check.outcome}`} data-check={check.id} data-outcome={check.outcome}>
        <Icon name={outcomeText[check.outcome].icon} size={18} className="v2-ready__check-icon" />
        <div className="v2-ready__check-body">
          <p className="v2-ready__check-title"><span><T>{checkLabelsV2[check.id]}</T></span> <span className="v2-ready__outcome"><T>{outcomeText[check.outcome].label}</T></span></p>
          <p className="v2-ready__check-text">{checkDetail(check, readiness)}</p>
        </div>
      </li>)}</ul>
    </section>
  </>
}

/** Last, collapsed: every identifier and binding of the evaluated draft, kept in full for audit. */
function TechnicalDetails({ readiness, productId, productName }: { readiness: DraftReadinessV2; productId: number; productName: string }) {
  const { draft, approval } = readiness
  const { quote, profile, rateEntry, storeRules } = draft.bindings
  const reviews = readiness.lines.filter((line) => line.live !== null)
  return <details className="v2-ready__details" data-testid="readiness-technical">
    <summary><T m={"{0}Détails techniques et liaisons"} v0={<Icon name="caret-down" size={16} className="v2-ready__summary-icon" />} /></summary>
    <div className="v2-ready__details-body">
      <p><T>Identifiants et empreinte du calcul évalué, et des décisions enregistrées pour lui, conservés pour l’audit. Rien ici ne s’approuve.</T></p>
      <dl className="v2-ready__facts" data-testid="readiness-facts">
        <div><dt><T>Bijou</T></dt><dd><T m={"{0} · n° {1}"} v0={<Content>{productName}</Content>} v1={productId} /></dd></div>
        <div><dt><T>Brouillon évalué</T></dt><dd><T m={"n° {0} · {1}"} v0={draft.id} v1={<T>{draftRevisionLabel(draft.revision)}</T>} /></dd></div>
        <div><dt><T>Cours lié</T></dt><dd><T m={"cours n° {0} · révision {1} · or {2} carats · {3} par gramme"} v0={quote.quoteId} v1={quote.revision} v2={quote.karat} v3={<PerGram amount={quote.amountPerGram} currency={quote.currency} />} /></dd></div>
        <div><dt><T>Taux lié</T></dt><dd>{rateEntry && profile
          ? <T m={"taux n° {0} · révision {1} · {2} · source « {3} » n° {4}"} v0={rateEntry.rateEntryId} v1={rateEntry.revision} v2={<Rate rate={rateEntry.rate} base={rateEntry.base} quote={rateEntry.quote} />} v3={<Content>{profile.label}</Content>} v4={profile.profileId} />
          : <T m={"aucun"} />}</dd></div>
        <div><dt><T>Arrondi lié</T></dt><dd>{storeRules.kind === 'revision'
          ? <T m={"règles n° {0} · révision {1} · multiple de {2}"} v0={storeRules.revisionId} v1={storeRules.revision} v2={<Money minor={storeRules.increment} currency={draft.sellingCurrency} />} />
          : <T m={"aucune règle : multiple de {0}"} v0={<Money minor={storeRules.increment} currency={draft.sellingCurrency} />} />}</dd></div>
        <div><dt><T>Moteur de calcul</T></dt><dd><code className="v2-ready__digest">{draft.pricingEngine}</code></dd></div>
        <div><dt><T>Empreinte du calcul (SHA-256)</T></dt><dd><code className="v2-ready__digest">{draft.digest}</code></dd></div>
        <div><dt><T>Examens applicables</T></dt><dd>{reviews.length ? reviews.map((line, index) => <Fragment key={line.live!.id}>{index > 0 && ', '}<T m={"n° {0}"} v0={line.live!.id} /></Fragment>) : <T m={"aucun"} />}</dd></div>
        <div><dt><T>Approbation</T></dt><dd>{approval.live
          ? <T m={"n° {0} · énoncé {1} · empreinte de l’énoncé {2} · connexion du {3}"} v0={approval.live.id} v1={approval.live.statementVersion} v2={<code className="v2-ready__digest">{approval.live.statementDigest}</code>} v3={<time dateTime={approval.live.authSignedInAt}><Ltr>{instant(approval.live.authSignedInAt)}</Ltr></time>} />
          : <T m={"aucune (énoncé en vigueur : {0})"} v0={APPROVAL_STATEMENT_VERSION_V2} />}</dd></div>
      </dl>
    </div>
  </details>
}

/**
 * The product's steps and, when its approval is stale and its price is not on sale, the notice's two columns, from
 * the same evaluation as the readiness section: the page shows them above the editor.
 */
export function calculatedPageParts({ assessment, reference, profileDeactivatedAt, sellingFacts, activations, latest, main }: Pick<CalculatedPriceReadinessV2Props,
  'assessment' | 'reference' | 'profileDeactivatedAt' | 'sellingFacts' | 'activations' | 'latest' | 'main'>): { readonly lifecycle: LifecycleModel; readonly stale: StaleParts | null } {
  const current = assessment.kind === 'assessed' ? assessment.current : null
  if (!current) return { lifecycle: FIRST_STEP, stale: null }
  const { draft, approval } = current
  const activation = assessCalculatedPriceActivationV2({ readiness: current, latest, main, sellingFacts, activations })
  const calculated = { state: 'done', at: draft.createdAt } as const
  if (onSaleApproval(approval, activation)) return { lifecycle: { calculate: calculated, approve: { state: 'done', approvalId: approval.live!.id }, activate: { state: 'done' }, publish: { state: 'done' } }, stale: null }
  if (approval.state === 'stale' && approval.live) {
    const live = approval.live
    const profileId = draft.bindings.profile?.profileId
    const props = {
      draft, approvalId: live.id, reasons: approval.staleReasons, sellingFacts,
      recovery: staleRecoveryOf(draft, approval.staleReasons, live.approved.grossMinor, reference),
      deactivatedAt: profileId !== undefined ? profileDeactivatedAt[profileId] ?? null : null,
    }
    return {
      lifecycle: { calculate: calculated, approve: { state: 'stale' }, activate: { state: 'after_approval' }, publish: { state: 'todo' } },
      stale: { main: <StaleApprovalMain {...props} />, aside: <StaleApprovalAside draft={draft} approvalId={live.id} sellingFacts={sellingFacts} /> },
    }
  }
  if (approval.state === 'approved' && approval.live) {
    const activated = activation.state.kind === 'draft' || activation.state.kind === 'draft_refused'
    return { lifecycle: { calculate: calculated, approve: { state: 'done', approvalId: approval.live.id }, activate: activated ? { state: 'done' } : { state: 'todo' }, publish: { state: 'todo' } }, stale: null }
  }
  return { lifecycle: FIRST_STEP, stale: null }
}

export interface CalculatedPriceReadinessV2Props {
  readonly productId: number
  readonly productName: string
  readonly assessment: AnyEngineReadiness
  readonly reference: ReferenceStateV2
  /** When each deactivated rate source was deactivated (« Désactivée le … »). */
  readonly profileDeactivatedAt: Readonly<Record<number, string>>
  /** When each gold quote was entered, for the activation dialog. */
  readonly quoteCreatedAt: Readonly<Record<number, string>>
  readonly selling: SellingPrice
  readonly sellingFacts: SellingFacts | null
  readonly ownerEmail: string | null
  readonly activations: readonly CalculatedPriceActivationEntry[]
  readonly latest: (VersionPricing & { readonly updatedAt: unknown }) | null
  readonly main: (VersionPricing & { readonly status: unknown }) | null
  readonly pendingEdits: boolean
  readonly evaluatedAt: string
}

/**
 * The approval-readiness section of a product whose history holds engine v2 records. Server-rendered; `evaluatedAt` is
 * the server time of this evaluation. The section's heading id is engine v1's, so the page and its links stay the same.
 */
export function CalculatedPriceReadinessV2({ productId, productName, assessment, quoteCreatedAt, selling, sellingFacts, ownerEmail, activations, latest, main, pendingEdits, evaluatedAt }: CalculatedPriceReadinessV2Props) {
  const current = assessment.kind === 'assessed' ? assessment.current : null
  const activation = assessCalculatedPriceActivationV2({ readiness: current, latest, main, sellingFacts, activations })
  return <section className="v2-panel v2-ready" aria-labelledby="calculated-price-readiness" data-testid="calculated-price-readiness" data-engine="v2">
    <header className="v2-ready__head">
      <h2 id="calculated-price-readiness"><T>Préparation à l’approbation</T></h2>
      <p><T>Ce que l’approbation exige pour ce calcul, les décisions du propriétaire enregistrées pour lui, et son approbation. Ni cette évaluation, ni ces décisions, ni une approbation ne publient un prix, et le prix de vente du bijou ne change pas.</T></p>
      <p className="v2-ready__meta"><T m={"Évaluée par le serveur le {0}."} v0={<time dateTime={evaluatedAt}><Ltr>{instant(evaluatedAt)}</Ltr></time>} /></p>
    </header>
    {assessment.kind === 'none' && <EmptyState title="Aucun brouillon à évaluer" icon="coins" headingLevel={3}><T>L’évaluation commencera au premier brouillon enregistré.</T></EmptyState>}
    {assessment.kind === 'unverifiable' && <Alert tone="danger" live="off" title="Bloqué pour l’approbation : historique incohérent">
      {assessment.history === 'engine'
        ? <T>Le brouillon actuel de ce bijou a été calculé avec l’ancienne méthode de calcul, retirée : il ne peut être ni approuvé ni activé. Préparez un nouveau brouillon ; rien n’a été modifié.</T>
        : <T m={"{0} ne peut pas être vérifié ; aucun calcul n’est évalué et aucune décision ni approbation ne peut être enregistrée. Rien n’a été modifié."} v0={assessment.history === 'drafts' ? <T m={"L’historique des brouillons de ce bijou"} /> : <T>L’historique des examens, accusés de réception et approbations de ce bijou</T>} />}
    </Alert>}
    {current && <>
      <Assessment readiness={current} productId={productId} selling={selling} sellingFacts={sellingFacts} ownerEmail={ownerEmail} activation={activation} pendingEdits={pendingEdits}
        quoteCreatedAt={quoteCreatedAt[current.draft.bindings.quote.quoteId] ?? null} />
      <TechnicalDetails readiness={current} productId={productId} productName={productName} />
    </>}
  </section>
}
