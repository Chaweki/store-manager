import type { ReactNode } from 'react'

import { T } from '../i18n/T'
import { Icon, type IconName } from '../v2/Icon'
import { Ltr } from '../v2/Ltr'
import { QuoteInstant } from '../QuoteInstant'

// The four steps of a calculated price (Calculer, Approuver, Activer, Publier), with where this product stands. The model
// is read by the server from the same evaluation as the readiness section (CalculatedPriceReadinessV2.tsx
// `lifecycleOf`); this component only shows it. On a phone the steps fold into « Étape n sur 4 » with the current step's
// text.

export type LifecycleStep =
  | { readonly state: 'here' }
  | { readonly state: 'todo' }
  | { readonly state: 'done'; readonly at?: string; readonly approvalId?: number }
  | { readonly state: 'stale' }
  | { readonly state: 'after_approval' }

export interface LifecycleModel {
  readonly calculate: LifecycleStep
  readonly approve: LifecycleStep
  readonly activate: LifecycleStep
  readonly publish: LifecycleStep
}

/** Before any approval: the retailer calculates. */
export const FIRST_STEP: LifecycleModel = { calculate: { state: 'here' }, approve: { state: 'todo' }, activate: { state: 'todo' }, publish: { state: 'todo' } }

const STEPS = [
  { key: 'calculate', title: <T>Calculer</T>, icon: 'calculator', text: <T>Le Manager calcule un prix à partir du cours de l’or, du taux et de vos règles. Rien n’est encore un prix de vente.</T> },
  { key: 'approve', title: <T>Approuver</T>, icon: 'check-circle', text: <T>Vous relisez le calcul et le confirmez avec votre mot de passe. Le prix en vente ne change pas.</T> },
  { key: 'activate', title: <T>Activer</T>, icon: 'tag', text: <T>Le prix approuvé devient le prix de vente du bijou, dans une nouvelle version. La vitrine ne change pas encore.</T> },
  { key: 'publish', title: <T>Publier</T>, icon: 'storefront', text: <T>Le bijou est mis en vente avec ce prix. Le Manager vérifie de nouveau le cours, le taux et l’arrondi.</T> },
] as const satisfies readonly { key: keyof LifecycleModel; title: ReactNode; icon: IconName; text: ReactNode }[]

function instant(value: string): ReactNode {
  return <QuoteInstant iso={value} />
}

function iconOf(step: LifecycleStep, own: IconName): IconName {
  return step.state === 'done' ? 'check' : step.state === 'stale' ? 'warning' : own
}

function Note({ step }: { step: LifecycleStep }) {
  switch (step.state) {
    case 'here': return <T>Vous êtes ici</T>
    case 'stale': return <T>Périmée · à refaire</T>
    case 'after_approval': return <T>Après une nouvelle approbation</T>
    case 'done': return step.approvalId !== undefined
      ? <T m={"Fait · approbation n° {0}"} v0={step.approvalId} />
      : step.at ? <T m={"Fait · le {0}"} v0={<time dateTime={step.at}><Ltr>{instant(step.at)}</Ltr></time>} /> : <T>Fait</T>
    default: return null
  }
}

export function PriceLifecycle({ model }: { model: LifecycleModel }) {
  const current = Math.max(0, STEPS.findIndex((step) => model[step.key].state !== 'done'))
  const next = STEPS[current + 1]
  return <section className="v2-panel v2-life" aria-labelledby="price-lifecycle">
    <h2 id="price-lifecycle" className="v2-sr-only"><T>Étapes du prix calculé</T></h2>
    <div className="v2-life__compact">
      <span className="v2-life__bars" aria-hidden="true">{STEPS.map((step, index) => <span key={step.key} data-done={index <= current || undefined} />)}</span>
      <p className="v2-life__where"><strong><T m={"Étape {0} sur 4 · {1}"} v0={current + 1} v1={STEPS[current].title} /></strong>
        {next && <span><T m={"Ensuite : {0}"} v0={next.title} /></span>}</p>
    </div>
    <ol className="v2-life__steps">
      {STEPS.map((step, index) => {
        const state = model[step.key]
        return <li key={step.key} className="v2-life__step" data-state={state.state} data-current={index === current || undefined} aria-current={index === current ? 'step' : undefined}>
          <p className="v2-life__title"><span className="v2-life__icon" aria-hidden="true"><Icon name={iconOf(state, step.icon)} size={16} /></span>{step.title}</p>
          <p className="v2-life__text">{step.text}</p>
          {state.state !== 'todo' && <p className="v2-life__note"><Note step={state} /></p>}
        </li>
      })}
    </ol>
  </section>
}
