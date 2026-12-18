import { useId, type ComponentPropsWithRef, type ReactNode } from 'react'

import { Icon } from './Icon'
import { classNames } from './class-names'
import { T } from '../i18n/T'

// Native checkbox and radio inputs carry the semantics and keyboard
// behaviour; the drawn box, ring and card follow the V2 design. The design
// has no disabled state for these controls, so none is offered.

type CheckboxProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'className' | 'disabled'> & { label: ReactNode; className?: string }

/** The V2 checkbox, unchecked and checked, with a visible label. */
export function Checkbox({ label, className, ...input }: CheckboxProps) {
  return <label className={classNames('v2-checkbox', className)}>
    <input {...input} type="checkbox" className="v2-checkbox__input" />
    <span className="v2-checkbox__box" aria-hidden="true"><Icon name="check" size={12} /></span>
    <span><T>{label}</T></span>
  </label>
}

/** Groups Choice cards under a visible legend; the radios share one name. */
export function ChoiceGroup({ legend, children, className }: { legend: string; children: ReactNode; className?: string }) {
  return <fieldset className={classNames('v2-choice-group', className)}>
    <legend className="v2-choice-group__legend"><T>{legend}</T></legend>
    {children}
  </fieldset>
}

type ChoiceProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'className' | 'disabled' | 'title'> & {
  title: string
  description?: string
  /** For example a "Direction approuvée" Badge. */
  badge?: ReactNode
  className?: string
}

/** The V2 choice card, default and selected: one radio card. The title row names the radio and the description describes it, so each is read once. */
export function Choice({ title, description, badge, className, ...input }: ChoiceProps) {
  const titleId = useId()
  const descriptionId = useId()
  return <label className={classNames('v2-choice', className)}>
    <input {...input} type="radio" className="v2-choice__input" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} />
    <span className="v2-choice__radio" aria-hidden="true" />
    <span className="v2-choice__body">
      <span className="v2-choice__title-row" id={titleId}><span className="v2-choice__title"><T>{title}</T></span><T>{badge}</T></span>
      {description && <span className="v2-choice__description" id={descriptionId}><T>{description}</T></span>}
    </span>
  </label>
}
