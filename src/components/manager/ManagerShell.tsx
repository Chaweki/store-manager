import type { ReactNode } from 'react'
import Link from 'next/link'

import { ManagerAccountMenu } from './ManagerAccountMenu'
import { ManagerBottomBar } from './ManagerBottomBar'
import { ManagerDrawer } from './ManagerDrawer'
import { ManagerSidebar } from './ManagerSidebar'
import { catalogueHref } from '@/cms/catalogue-origin'
import { storefrontDestination, type Breadcrumb, type ManagerSection } from './shell-navigation'
import { LanguageSwitch } from './LanguageControls'
import { ThemeMenu } from './ThemeControls'
import { Badge } from './v2/Badge'
import { Icon } from './v2/Icon'
import { Content } from './i18n/Content'
import { T } from './i18n/T'

/** Top-bar breadcrumbs; the last entry without a link is the current page. */
function Breadcrumbs({ items }: { items: Breadcrumb[] }) {
  return <nav className="v2-breadcrumbs" aria-labelledby="manager-breadcrumbs-label">
    <span id="manager-breadcrumbs-label" hidden><T>Fil d’Ariane</T></span>
    <ol>
      {items.map((item, index) => <li key={`${index}-${item.label}`}>
        {index > 0 && <Icon name="caret-right" size={12} className="v2-breadcrumbs__separator" />}
        {item.href
          ? <Link href={item.href}>{item.content ? <Content>{item.label}</Content> : <T>{item.label}</T>}</Link>
          : <span aria-current={index === items.length - 1 ? 'page' : undefined}>{item.content ? <Content>{item.label}</Content> : <T>{item.label}</T>}</span>}
      </li>)}
    </ol>
  </nav>
}

/**
 * The Manager shell:
 * - 1024 px and wider: the 248 px sidebar and a top bar with breadcrumbs, the
 *   demonstration badge and the account menu;
 * - 768–1023 px: a top bar with the drawer's menu button and the account menu;
 * - narrower: a top bar, the bottom bar and its Plus sheet.
 * Pages render it only after ownerSession(); it reads no data of its own.
 * listPage marks the section's entry as the current page; a section's other
 * pages are inside it (aria-current="true").
 */
export function ManagerShell({ children, breadcrumbs, listPage = false, section = 'products' }: { children: ReactNode; breadcrumbs: Breadcrumb[]; listPage?: boolean; section?: ManagerSection }) {
  const current = listPage ? 'page' : 'true'
  return <div className="v2-shell">
    <a className="v2-skip-link" id="manager-skip-link" href="#manager-content"><T>Aller au contenu</T></a>
    <aside className="v2-shell__sidebar" aria-labelledby="manager-sidebar-label">
      <span id="manager-sidebar-label" hidden><T>Navigation du gestionnaire</T></span>
      <ManagerSidebar current={current} section={section} idPrefix="sidebar" />
    </aside>
    <div className="v2-shell__workspace">
      <header className="v2-topbar">
        <ManagerDrawer><ManagerSidebar current={current} section={section} idPrefix="drawer" /></ManagerDrawer>
        <span className="v2-topbar__wordmark" lang="fr">Maison Ondaine</span>
        <Breadcrumbs items={breadcrumbs} />
        <div className="v2-topbar__end">
          <Badge tone="illustrative" className="v2-topbar__scope"><T>Démonstration privée</T></Badge>
          {/* The language switch and the theme menu, from 768 px; below,
              the « Plus » sheet has them. */}
          <div className="v2-topbar__language"><LanguageSwitch name="manager-language-top" /></div>
          <div className="v2-topbar__theme"><ThemeMenu /></div>
          <ManagerAccountMenu />
        </div>
      </header>
      <main className="manager-main v2-shell__main" id="manager-content" tabIndex={-1}>{children}</main>
    </div>
    <ManagerBottomBar current={current} section={section} storefrontHref={catalogueHref(storefrontDestination.href)} />
  </div>
}
