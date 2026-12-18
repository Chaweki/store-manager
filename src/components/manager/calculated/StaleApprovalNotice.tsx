import { Fragment, type ReactNode } from 'react'
import Link from 'next/link'

import { parseSignedRationalText } from '@/domain/calculated-price-draft-v2'
import type { RegistryCurrency } from '@/domain/currency-registry'
import { add, rational, type Rational } from '@/domain/exact-rational'
import type { CalculatedDraftRecordV2 } from '@/server/modules/calculated-prices/any-engine'
import type { ApprovalStaleReasonV2 } from '../calculated-price-approval-contract-v2'
import type { SellingFacts } from '../calculated-price-approval-contract'
import { formatDecimalText } from '../calculated-price-draft-view'
import { staleText } from './readiness-text'
import { Badge } from '../v2/Badge'
import { Icon } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { ExactMoney, Money, PerGram, Rate, SellingNow } from './Amounts'
import type { StaleFacts, StaleRecovery } from './stale-recovery'
import { QuoteInstant } from '../QuoteInstant'

// The stale-approval notice: one « Avis de péremption » for every reason, in plain words, with the next
// step. Every notice says the price on sale did not change and nothing was activated or published, then three numbered
// steps and one primary action, which opens the editor on this page: the retailer prepares the new draft there, with
// the current quote, rate and rounding (nothing is recorded until they save). The technical reason is never shown.
//
// Layout: the notice and « Ce que le nouveau … change » (the approved price against today's, « Indicatif », and
// the table by element) in the page's main column, under the product's steps; « Ce qui reste en place » and « Pourquoi
// « périmée » ? » beside them (StaleApprovalAside). Each reason keeps its own title from the catalogue.

/** Every stale reason in words: engine v2's own, then engine v1's, as engine v1's section says them. */
export function staleReasonText(reason: string): string {
  return (GUIDED_TEXT as Readonly<Record<string, string>>)[reason] ?? (staleText as Readonly<Record<string, string>>)[reason] ?? reason
}

const EDITOR_ANCHOR = '#calculated-price-editor'

function instant(value: string): ReactNode {
  return <QuoteInstant iso={value} />
}

/** Two lists and the arrow between them; a <dl> holds only its groups. */
function Compare({ before, after, beforeLabel, afterLabel }: { before: ReactNode; after: ReactNode; beforeLabel: ReactNode; afterLabel: ReactNode }) {
  return <div className="v2-stale__compare">
    <dl><dt>{beforeLabel}</dt><dd>{before}</dd></dl>
    <span className="v2-glyph v2-mirror v2-stale__arrow" aria-hidden="true">→</span>
    <dl className="v2-stale__after"><dt>{afterLabel}</dt><dd>{after}</dd></dl>
  </div>
}

interface Lead {
  readonly title: ReactNode
  readonly sentence: ReactNode
  readonly compare?: ReactNode
  readonly first: ReactNode
  readonly primary: ReactNode
  readonly secondary?: { readonly href: string; readonly label: ReactNode }
}

/** What the notice says for its lead reason: title, explanation, comparison, first step and actions. */
function leadOf(facts: StaleFacts, currency: RegistryCurrency, recovery: StaleRecovery, deactivatedAt: string | null): Lead {
  const preview = recovery.preview
  const price = preview && <T m={"{0} au lieu de {1}"} v0={<Money minor={preview.grossMinor} currency={currency} />} v1={<Money minor={recovery.approvedGrossMinor} currency={currency} />} />
  switch (facts.reason) {
    case 'rate_changed': return {
      title: <T>Le taux de change a changé</T>,
      sentence: facts.current
        ? <T m={"Le taux n° {0} a été remplacé par le taux n° {1} dans la source « {2} ». Le calcul approuvé utilisait l’ancien taux."} v0={facts.bound.id} v1={facts.current.id} v2={<Content>{facts.profileLabel}</Content>} />
        : <T m={"Le taux n° {0} de la source « {1} » n’est plus actif. Le calcul approuvé utilisait ce taux."} v0={facts.bound.id} v1={<Content>{facts.profileLabel}</Content>} />,
      compare: <Compare beforeLabel={<T>Avant</T>} afterLabel={<T>Après</T>} before={<Rate rate={facts.bound.rate} base={facts.bound.base} quote={facts.bound.quote} />}
        after={facts.current ? <Rate rate={facts.current.rate} base={facts.current.base} quote={facts.current.quote} /> : <T>Aucun taux actif</T>} />,
      first: facts.current
        ? price ? <T m={"Préparez un nouveau brouillon avec le taux n° {0} : {1}."} v0={facts.current.id} v1={price} /> : <T m={"Préparez un nouveau brouillon avec le taux n° {0}. L’aperçu se met à jour tout de suite."} v0={facts.current.id} />
        : <T>Préparez un nouveau brouillon et choisissez une source qui a un taux actif. Aucune n’est choisie pour vous.</T>,
      primary: facts.current ? <T m={"Recalculer avec le taux n° {0}"} v0={facts.current.id} /> : <T>Préparer un nouveau brouillon</T>,
      secondary: { href: '/manager/exchange-rates', label: <T m={"Voir les taux de {0}"} v0={<Content>{facts.profileLabel}</Content>} /> },
    }
    case 'profile_changed': return {
      title: <T>La source de taux a changé</T>,
      sentence: <T m={"La source « {0} » a été désactivée après votre approbation. Ses taux restent dans l’historique, mais ne servent plus à de nouveaux prix."} v0={<Content>{facts.profile.label}</Content>} />,
      compare: <Compare beforeLabel={<T>Source utilisée</T>} afterLabel={<T>Aujourd’hui</T>} before={<Content>{facts.profile.label}</Content>}
        after={deactivatedAt ? <T m={"Désactivée le {0}"} v0={<time dateTime={deactivatedAt}><Ltr>{instant(deactivatedAt)}</Ltr></time>} /> : <T>Désactivée</T>} />,
      first: <T>Préparez un nouveau brouillon et choisissez une source active. Aucune n’est choisie pour vous.</T>,
      primary: <T>Préparer un nouveau brouillon</T>,
      secondary: { href: '/manager/exchange-rates', label: <T>Voir les sources de taux</T> },
    }
    case 'store_rounding_changed': return {
      title: <T>Les règles d’arrondi ont changé</T>,
      sentence: <T m={"Le palier d’arrondi de la boutique est passé de {0} à {1} après votre approbation."} v0={<Money minor={facts.bound} currency={facts.currency} />} v1={<Money minor={facts.current} currency={facts.currency} />} />,
      compare: <Compare beforeLabel={<T>Palier approuvé</T>} afterLabel={<T>Palier actuel</T>}
        before={<T m={"{0} → {1}"} v0={<Money minor={facts.bound} currency={facts.currency} />} v1={<Money minor={recovery.approvedGrossMinor} currency={facts.currency} />} />}
        after={preview ? <T m={"{0} → {1}"} v0={<Money minor={facts.current} currency={facts.currency} />} v1={<Money minor={preview.grossMinor} currency={facts.currency} />} /> : <Money minor={facts.current} currency={facts.currency} />} />,
      first: preview ? <T m={"Préparez un nouveau brouillon : il suit le nouveau palier, {0}."} v0={<Money minor={preview.grossMinor} currency={currency} />} /> : <T>Préparez un nouveau brouillon : il suit le nouveau palier.</T>,
      primary: <T>Recalculer avec le nouveau palier</T>,
      secondary: { href: '/manager/price-rounding', label: <T>Voir les règles d’arrondi</T> },
    }
    case 'quote_changed': return {
      title: <T>Le cours de l’or a été remplacé</T>,
      sentence: facts.current
        ? <T m={"Le cours n° {0} ({1}, {2} carats) a été remplacé par le cours n° {3}. Le calcul approuvé utilisait l’ancien cours."} v0={facts.bound.id} v1={facts.bound.currency} v2={facts.bound.karat} v3={facts.current.id} />
        : <T m={"Le cours n° {0} ({1}, {2} carats) n’est plus actif. Le calcul approuvé utilisait ce cours."} v0={facts.bound.id} v1={facts.bound.currency} v2={facts.bound.karat} />,
      compare: <Compare beforeLabel={<T>Avant</T>} afterLabel={<T>Après</T>} before={<T m={"{0} par gramme"} v0={<PerGram amount={facts.bound.amountPerGram} currency={facts.bound.currency} />} />}
        after={facts.current ? <T m={"{0} par gramme"} v0={<PerGram amount={facts.current.amountPerGram} currency={facts.current.currency} />} /> : <T>Aucun cours actif</T>} />,
      first: facts.current
        ? price ? <T m={"Préparez un nouveau brouillon avec le cours n° {0} : {1}."} v0={facts.current.id} v1={price} /> : <T m={"Préparez un nouveau brouillon avec le cours n° {0}."} v0={facts.current.id} />
        : <T>Saisissez un cours de l’or, puis préparez un nouveau brouillon.</T>,
      primary: facts.current ? <T m={"Recalculer avec le cours n° {0}"} v0={facts.current.id} /> : <T>Préparer un nouveau brouillon</T>,
      secondary: { href: '/manager/gold-rates', label: <T>Voir les cours de l’or</T> },
    }
    case 'engine_changed': return {
      title: <T>La méthode de calcul a été mise à jour</T>,
      sentence: <T>Le Manager calcule désormais les prix avec une méthode plus récente. Ce calcul a été fait avec l’ancienne.</T>,
      first: <T>Préparez un nouveau brouillon : il utilise la méthode actuelle, avec les mêmes cours, taux et arrondi.</T>,
      primary: <T>Préparer un nouveau brouillon</T>,
    }
  }
}

function Steps({ first }: { first: ReactNode }) {
  return <>
    <p className="v2-stale__steps-title"><T>Pour continuer</T></p>
    <ol className="v2-stale__steps">
      <li><span>{first}</span></li>
      <li><span><T>Relisez-le et approuvez-le à nouveau, avec votre mot de passe.</T></span></li>
      <li><span><T>Activez-le, puis publiez le bijou quand vous êtes prêt.</T></span></li>
    </ol>
  </>
}

function Actions({ primary, secondary }: { primary: ReactNode; secondary?: { href: string; label: ReactNode } }) {
  return <div className="v2-stale__actions">
    <a href={EDITOR_ANCHOR} className="v2-button v2-button--primary" data-testid="stale-recover"><Icon name="arrows-clockwise" size={18} /><span>{primary}</span></a>
    {secondary && <Link href={secondary.href} className="v2-stale__link"><Icon name="arrow-square-out" size={16} /><span>{secondary.label}</span></Link>}
  </div>
}

function exact(text: string): Rational | null {
  return parseSignedRationalText(text)
}

function minus(a: Rational | null, b: Rational | null): Rational | null {
  return a && b ? add(a, rational(-b.numerator, b.denominator)) : null
}

function Term({ value, currency, strong }: { value: Rational | null; currency: RegistryCurrency; strong?: boolean }) {
  const shown = value ? <ExactMoney value={value} currency={currency} /> : <T>illisible</T>
  return strong ? <strong>{shown}</strong> : shown
}

/** « Ce que le nouveau … change »: the approved price against today's, then the table by element. */
function ChangePreview({ draft, recovery }: { draft: CalculatedDraftRecordV2; recovery: StaleRecovery }) {
  const preview = recovery.preview
  if (!preview) return null
  const currency = draft.sellingCurrency
  const reason = recovery.lead?.reason
  const rateId = reason === 'rate_changed' && preview.rate ? preview.rate.id : null
  const quoteId = reason === 'quote_changed' ? preview.quote.id : null
  const before = draft.evidence
  const after = preview.evidence
  const converted = draft.mode === 'converted'
  const sameQuote = preview.quote.id === draft.bindings.quote.quoteId
  const weight = <Ltr>{formatDecimalText(draft.inputs.netWeightGrams)}</Ltr>
  const quoteTerm = sameQuote ? <PerGram amount={draft.bindings.quote.amountPerGram} currency={draft.bindings.quote.currency} /> : <T>cours de l’or</T>
  const method = draft.inputs.method
  return <section className="v2-panel v2-stale__preview" aria-labelledby={`stale-preview-${draft.id}`} data-testid="stale-preview">
    <div className="v2-stale__preview-head">
      <h2 id={`stale-preview-${draft.id}`}>{reason === 'rate_changed' ? <T>Ce que le nouveau taux change</T> : reason === 'quote_changed' ? <T>Ce que le nouveau cours change</T> : reason === 'store_rounding_changed' ? <T>Ce que le nouveau palier change</T> : <T>Ce que le nouveau calcul change</T>}</h2>
      <Badge tone="illustrative"><T>Indicatif</T></Badge>
    </div>
    <p>{rateId !== null
      ? <T m={"Aperçu calculé avec le taux n° {0}. Rien n’est enregistré tant que vous ne préparez pas un nouveau brouillon."} v0={rateId} />
      : quoteId !== null ? <T m={"Aperçu calculé avec le cours n° {0}. Rien n’est enregistré tant que vous ne préparez pas un nouveau brouillon."} v0={quoteId} />
        : <T>Aperçu calculé avec le cours, le taux et l’arrondi actuels. Rien n’est enregistré tant que vous ne préparez pas un nouveau brouillon.</T>}</p>
    <Compare beforeLabel={<T>Prix calculé approuvé</T>}
      afterLabel={rateId !== null ? <T m={"Avec le taux n° {0}"} v0={rateId} /> : quoteId !== null ? <T m={"Avec le cours n° {0}"} v0={quoteId} /> : <T>Avec les valeurs actuelles</T>}
      before={<Money minor={recovery.approvedGrossMinor} currency={currency} />} after={<strong><Money minor={preview.grossMinor} currency={currency} /></strong>} />
    {/* WCAG 1.4.10 (reflow): on a narrow phone the table scrolls in its own region, never the page; named by the
        caption and reachable from the keyboard. */}
    <div className="v2-stale__table-scroll" role="region" aria-labelledby={`stale-table-${draft.id}`} tabIndex={0}>
    <table className="v2-stale__table">
      <caption id={`stale-table-${draft.id}`} className="v2-sr-only"><T>Ce qui change, élément par élément</T></caption>
      <thead><tr><th scope="col"><T>Élément</T></th><th scope="col"><T>Approuvé</T></th><th scope="col"><T>Nouveau</T></th></tr></thead>
      <tbody>
        <tr>
          <th scope="row"><span><T>Valeur de l’or</T></span><span className="v2-stale__table-detail">{converted ? <T m={"{0} g × {1} × taux"} v0={weight} v1={quoteTerm} /> : <T m={"{0} g × {1}"} v0={weight} v1={quoteTerm} />}</span></th>
          <td><Term value={exact(before.goldValue)} currency={currency} /></td>
          <td><Term value={exact(after.goldValue)} currency={currency} strong /></td>
        </tr>
        <tr>
          <th scope="row"><span><T>Façon et marge</T></span><span className="v2-stale__table-detail">{method.kind === 'cost_plus'
            ? <T m={"façon, frais et marge de {0} %"} v0={<Ltr>{formatDecimalText(method.markupPercent)}</Ltr>} />
            : <T m={"façon, frais et multiplicateur {0}"} v0={<Ltr>{formatDecimalText(method.multiplier)}</Ltr>} />}</span></th>
          <td><Term value={minus(exact(before.formulaOutput), exact(before.goldValue))} currency={currency} /></td>
          <td><Term value={minus(exact(after.formulaOutput), exact(after.goldValue))} currency={currency} strong /></td>
        </tr>
        <tr>
          <th scope="row"><span><T>TTC après arrondi</T></span><span className="v2-stale__table-detail"><T m={"multiple de {0}"} v0={<Money minor={preview.increment} currency={currency} />} /></span></th>
          <td><Money minor={recovery.approvedGrossMinor} currency={currency} /></td>
          <td><strong><Money minor={preview.grossMinor} currency={currency} /></strong></td>
        </tr>
      </tbody>
    </table>
    </div>
  </section>
}

type NoticeProps = {
  draft: CalculatedDraftRecordV2; approvalId: number; reasons: readonly ApprovalStaleReasonV2[]; recovery: StaleRecovery
  sellingFacts: SellingFacts | null; deactivatedAt: string | null
}

/**
 * The notice of a stale v2 approval and the comparison of the approved price with today's preview (the main column).
 * `reasons` is the evaluator's list; every reason is listed, the first guided one explained.
 */
export function StaleApprovalMain({ draft, reasons, recovery, sellingFacts, deactivatedAt }: NoticeProps) {
  const currency = draft.sellingCurrency
  const lead = recovery.lead ? leadOf(recovery.lead, currency, recovery, deactivatedAt) : null
  return <div className="v2-stale" data-testid="stale-approval" data-reasons={reasons.join(' ')}>
    <section className="v2-stale__notice" aria-labelledby={`stale-${draft.id}`}>
      <span className="v2-stale__icon" aria-hidden="true"><Icon name="warning" size={22} /></span>
      <div className="v2-stale__body">
        <div className="v2-stale__head">
          <h2 id={`stale-${draft.id}`} className="v2-stale__heading"><T>Cette approbation n’est plus valable</T></h2>
          <Badge tone="incomplete"><T>Approbation périmée</T></Badge>
        </div>
        {lead ? <>
          <p className="v2-stale__reason"><strong className="v2-stale__title">{lead.title}</strong> {lead.sentence}</p>
          {lead.compare}
        </> : <p><T m={"Elle ne correspond plus à ce calcul : {0}."} v0={recovery.others.map((reason, index) => <Fragment key={reason}>{index > 0 && ' ; '}<T>{staleReasonText(reason)}</T></Fragment>)} /></p>}
        {(recovery.guided.length > 1 || (lead && recovery.others.length > 0)) && <ul className="v2-ready__stale" data-testid="approval-stale-reasons">
          {recovery.guided.slice(1).map((facts) => <li key={facts.reason} data-reason={facts.reason}><T>{GUIDED_TEXT[facts.reason]}</T></li>)}
          {recovery.others.map((reason) => <li key={reason} data-reason={reason}><T>{staleReasonText(reason)}</T></li>)}
        </ul>}
        {/* A general « Rien n’a été activé ni publié » would read as false on a product activated before the approval
            went stale; the sentence is about this change only. */}
        <p className="v2-stale__safe"><Icon name="check-circle" size={18} /><span><T m={"Le prix en vente ne change pas ({0}). Ce changement n’a rien activé ni publié."} v0={<SellingNow facts={sellingFacts} />} /></span></p>
        <Steps first={lead ? lead.first : <T>Préparez un nouveau brouillon. L’aperçu se met à jour tout de suite.</T>} />
        <Actions primary={lead ? lead.primary : <T>Préparer un nouveau brouillon</T>} secondary={lead?.secondary} />
      </div>
    </section>
    <ChangePreview draft={draft} recovery={recovery} />
  </div>
}

/** What stays in place, and why an approval goes stale (the right-hand column). */
export function StaleApprovalAside({ draft, approvalId, sellingFacts }: Pick<NoticeProps, 'draft' | 'approvalId' | 'sellingFacts'>) {
  return <>
    <section className="v2-panel v2-stale__kept" aria-labelledby={`stale-kept-${draft.id}`}>
      <h2 id={`stale-kept-${draft.id}`}><T>Ce qui reste en place</T></h2>
      <ul>
        <li><Icon name="storefront" size={18} /><span><strong><T>Prix en vente</T></strong> <T m={"{0}. Il ne change qu’à la publication."} v0={<SellingNow facts={sellingFacts} />} /></span></li>
        <li><Icon name="clock" size={18} /><span><strong><T m={"Approbation n° {0}"} v0={approvalId} /></strong> <T>gardée dans l’historique, avec son texte et la date.</T></span></li>
        <li><Icon name="list" size={18} /><span><strong><T>Brouillon de calcul</T></strong> <T>Consultable dans l’historique. Le nouveau calcul le remplacera.</T></span></li>
      </ul>
    </section>
    <section className="v2-stale__why" aria-labelledby={`stale-why-${draft.id}`}>
      <h2 id={`stale-why-${draft.id}`}><T>Pourquoi « périmée » ?</T></h2>
      <p><T>Une approbation vaut pour un calcul précis : un cours de l’or, un taux, une source de taux et un palier d’arrondi. Si l’un d’eux change, approuvez de nouveau. Le Manager ne change jamais un prix en vente tout seul.</T></p>
      <p><T>« Périmé » sur un cours ou un taux : il a plus de 7 jours, c’est un rappel et rien n’est bloqué.</T></p>
    </section>
  </>
}

/** Both columns, in one piece (the unit tests; the page renders them apart). */
export function StaleApprovalNotice(props: NoticeProps) {
  return <>
    <StaleApprovalMain {...props} />
    <StaleApprovalAside draft={props.draft} approvalId={props.approvalId} sellingFacts={props.sellingFacts} />
  </>
}

// Listed in i18n/dynamic-messages.ts, which the catalogue cannot read from here.
const GUIDED_TEXT: Readonly<Record<StaleFacts['reason'], string>> = {
  rate_changed: 'le taux de change lié a été remplacé',
  profile_changed: 'la source de taux liée a été désactivée',
  store_rounding_changed: 'le palier d’arrondi de la boutique a changé',
  quote_changed: 'le cours de l’or lié a été remplacé',
  engine_changed: 'la méthode de calcul a été mise à jour',
}
