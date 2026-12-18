'use client'

import { Icon } from './v2/Icon'
import { classNames } from './v2/class-names'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

export type StepView = { key: string; label: string; meta: string; state: 'done' | 'current' | 'upcoming' | 'error'; reachable: boolean }

// q6gi5 V2/Step/Done, Current, Upcoming and Error. Below 768 px the same buttons
// become the four bars of dagUY, under "Étape 1 sur 4"; their text stays readable
// by screen readers and each bar remains a 44 px target.
export function ProductEditorSteps({ steps, current, onSelect }: { steps: StepView[]; current: number; onSelect: (index: number) => void }) {
  const ts = useTs()
  return <nav className="v2-editor__steps" aria-label={ts("Étapes du bijou")}>
    <p className="v2-editor__step-count" aria-hidden="true"><T m={"Étape {0} sur {1}"} v0={current + 1} v1={steps.length} /></p>
    <ol>
      {steps.map((step, index) => <li key={step.key}>
        <button type="button" className={classNames('v2-editor__step', `v2-editor__step--${step.state}`)} aria-current={index === current ? 'step' : undefined} disabled={!step.reachable} onClick={() => onSelect(index)}>
          <span className="v2-editor__step-marker">
            {step.state === 'done' ? <Icon name="check" size={14} /> : step.state === 'error' ? <Icon name="warning" size={14} /> : <span><T>{index + 1}</T></span>}
          </span>
          <span className="v2-editor__step-text">
            <span className="v2-editor__step-label"><T>{step.label}</T></span>
            <span className="v2-editor__step-meta"><T>{step.meta}</T></span>
          </span>
        </button>
      </li>)}
    </ol>
  </nav>
}
