import type { PublicationStatus } from '@/cms/product-readiness'

import { publicationStatusLabel } from './product-list-format'
import { Badge, type BadgeTone } from './v2/Badge'
import { T } from './i18n/T'

const tones: Record<PublicationStatus['kind'], BadgeTone> = { published: 'published', 'published-pending': 'published', draft: 'draft', incomplete: 'incomplete' }

/** No board draws the pending status, so it uses the published tone and may wrap in a narrow column. */
export function ProductStatusBadge({ status }: { status: PublicationStatus }) {
  return <Badge tone={tones[status.kind]} className={status.kind === 'published-pending' ? 'v2-badge--wrap' : undefined}>
    {status.kind === 'incomplete' ? <T m="À compléter · {0}" v0={status.missing} /> : <T>{publicationStatusLabel(status)}</T>}
    {status.kind === 'incomplete' && <span className="v2-sr-only"> {' '}<T m={"({0} élément{1} à compléter pour publier)"} v0={status.missing} v1={status.missing < 2 ? '' : 's'} /></span>}
  </Badge>
}
