import type { ComponentPropsWithRef, ReactNode } from 'react'

import { T } from '../i18n/T'

import { Icon, type IconName } from './Icon'
import { classNames } from './class-names'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function buttonClassName(variant: ButtonVariant, className?: string) {
  return classNames('v2-button', `v2-button--${variant}`, className)
}

type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  variant?: ButtonVariant
  icon?: IconName
  /**
   * Shows the q6gi5 loading state, for example with the label "Enregistrement…". The button keeps focus
   * but does nothing meanwhile: it drops onClick and renders as type="button", so it cannot submit a form.
   * No handler is added, so server components can render it too.
   */
  loading?: boolean
  children: ReactNode
}

// q6gi5 V2/Button/Primary, Secondary, Ghost and Danger, with their hover,
// focus, disabled and loading overrides. One primary button per area.
export function Button({ variant = 'secondary', icon, loading = false, className, type = 'button', onClick, children, ...button }: ButtonProps) {
  return <button {...button} type={loading ? 'button' : type} onClick={loading ? undefined : onClick} className={buttonClassName(variant, className)} aria-disabled={loading ? true : button['aria-disabled']} data-loading={loading ? '' : undefined}>
    {loading ? <Icon name="circle-notch" className="v2-spin" /> : icon && <Icon name={icon} />}
    <span><T>{children}</T></span>
  </button>
}

type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'children' | 'aria-label'> & {
  icon: IconName
  /** Required accessible name, for example "Actions pour Bague Étoile". */
  label: string
  quiet?: boolean
}

// q6gi5 V2/Button/Icon (40 × 40, bordered) and V2/Button/IconQuiet (36 × 36);
// both become 44 × 44 on touch screens.
export function IconButton({ icon, label, quiet = false, className, type = 'button', ...button }: IconButtonProps) {
  return <button {...button} type={type} aria-label={label} className={classNames('v2-button v2-icon-button', quiet ? 'v2-button--ghost v2-icon-button--quiet' : 'v2-button--secondary', className)}>
    <Icon name={icon} size={18} />
  </button>
}
