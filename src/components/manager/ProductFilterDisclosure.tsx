'use client'

import { useId, useState, type ReactNode } from 'react'

import { Icon } from './v2/Icon'
import { T } from './i18n/T'

// Below 1024 px the toolbar shows "Filtres · N" or a
// filter icon; the open state is an inline disclosure under the toolbar. From 1024 px the CSS always
// shows the filters and hides the button. N counts the active URL filters.
export function ProductFilterDisclosure({ activeCount, children }: { activeCount: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const label = `Filtres · ${activeCount}`
  return <>
    <button type="button" className="v2-button v2-button--secondary v2-list__filter-toggle" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen((current) => !current)}>
      <Icon name="funnel" className="v2-list__filter-icon-wide" />
      <Icon name="sliders-horizontal" size={20} className="v2-list__filter-icon-narrow" />
      <span className="v2-list__filter-label"><T>{label}</T></span>
    </button>
    <div id={regionId} className="v2-list__filters" data-open={open ? '' : undefined}>{children}</div>
  </>
}
