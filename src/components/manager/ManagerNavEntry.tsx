import Link from 'next/link'

import type { Destination } from './shell-navigation'
import { Icon } from './v2/Icon'
import { T } from './i18n/T'

export type CurrentState = 'page' | 'true'

/**
 * One navigation entry: a link, marked with aria-current when it is the current section. Rendered by the server sidebar
 * and by the client drawer and bottom bar, so it takes no handlers.
 */
export function NavEntry({ destination, current, variant = 'row' }: { destination: Destination; current?: CurrentState; variant?: 'row' | 'tab' }) {
  const className = variant === 'tab' ? 'v2-tab' : 'v2-nav-item'
  return <Link href={destination.href} className={className} aria-current={current}>
    <T>
      <Icon name={destination.icon} size={variant === 'tab' ? 22 : 18} />
      <span className={`${className}__label`}><T>{destination.label}</T></span>
    </T>
  </Link>
}
