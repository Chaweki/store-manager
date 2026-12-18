import { LogoutButton } from './LogoutButton'
import { NavEntry, type CurrentState } from './ManagerNavEntry'
import { catalogueHref } from '@/cms/catalogue-origin'
import { dashboardDestination, destinationGroups, sectionDestinations, storefrontDestination, type ManagerSection } from './shell-navigation'
import { T } from './i18n/T'

/**
 * q6gi5 V2/Sidebar (VqGLG): wordmark, the grouped navigation and a footer
 * with the storefront link and sign-out. The desktop sidebar and the tablet
 * drawer both render it; idPrefix keeps their group-label ids unique.
 */
export function ManagerSidebar({ current, section = 'products', idPrefix }: { current: CurrentState; section?: ManagerSection; idPrefix: string }) {
  return <div className="v2-sidebar">
    <div className="v2-sidebar__brand">
      <span className="v2-sidebar__wordmark" lang="fr">Maison Ondaine</span>{' '}
      <span className="v2-sidebar__subtitle"><T>Espace de gestion · démonstration</T></span>
    </div>
    <nav className="v2-sidebar__nav" aria-labelledby={`${idPrefix}-nav-label`}>
      <span id={`${idPrefix}-nav-label`} hidden><T>Gestion</T></span>
      <ul className="v2-nav-list">
        <li><NavEntry destination={dashboardDestination} current={section === 'dashboard' ? current : undefined} /></li>
      </ul>
      {destinationGroups.map((group) => {
        const labelId = `${idPrefix}-${group.id}`
        return <div key={group.label} className="v2-nav-group">
          <p className="v2-nav-group__label" id={labelId}><T>{group.label}</T></p>
          <ul className="v2-nav-list" aria-labelledby={labelId}>
            {group.items.map((item) => <li key={item.label}><NavEntry destination={item} current={item === sectionDestinations[section] ? current : undefined} /></li>)}
          </ul>
        </div>
      })}
    </nav>
    <div className="v2-sidebar__footer">
      <NavEntry destination={{ ...storefrontDestination, href: catalogueHref(storefrontDestination.href) }} />
      <LogoutButton />
    </div>
  </div>
}
