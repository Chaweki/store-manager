import Link from 'next/link'

import type { FoundDraft } from './useDraftCreation'
import { Button } from './v2/Button'
import { Checkbox } from './v2/Choice'
import { Alert } from './v2/Feedback'
import { Ltr } from './v2/Ltr'
import { T } from './i18n/T'

// The creation's pending-request notice (moved from the former five-field form, same wording and rules): the
// request's reference, the receipt check, the confirmed product, and the explicit release.
export function DraftCreationRecovery({ pending, pendingSlug, message, found, acknowledged, busy, onCheck, onAcknowledge, onRelease }: {
  pending: boolean
  pendingSlug: string | null
  message: string
  found: FoundDraft | null
  acknowledged: boolean
  busy: boolean
  onCheck: () => void
  onAcknowledge: (acknowledged: boolean) => void
  onRelease: () => void
}) {
  return <div className="v2-editor__creation">
    <p role="status" aria-live="polite"><T>{message}</T></p>
    {pending && <Alert tone="warning" live="off" title="Demande de création en attente" actions={<Button disabled={busy} onClick={onCheck}><T>Vérifier le reçu</T></Button>}>
      <p><T m={"Demande en attente : {0}"} v0={<strong>{pendingSlug ?? <T m={"ancienne demande"} />}</strong>} /></p>
      <p><T>La demande peut encore aboutir. Abandonner peut entraîner un doublon si vous créez une autre demande.</T></p>
      <Checkbox checked={acknowledged} onChange={(event) => onAcknowledge(event.currentTarget.checked)} label="Je comprends que le résultat reste incertain et que l’abandon peut entraîner un doublon." />
      <Button disabled={!acknowledged || busy} onClick={onRelease}><T>Lever le blocage et permettre une nouvelle tentative</T></Button>
    </Alert>}
    {found && <p><T m={"Identifiant stable : {0}. {1}"} v0={<Ltr>{found.stableId}</Ltr>} v1={<Link href={`/manager/${found.productId}/edit`}><T>Ouvrir le produit pour vérification</T></Link>} /></p>}
  </div>
}
