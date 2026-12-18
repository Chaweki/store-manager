'use client'

import { useId, useRef, type FormEvent } from 'react'

import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'
import { AffectedList } from '../pricing/AffectedList'
import { Button } from '../v2/Button'
import { Dialog } from '../v2/Dialog'
import { Alert } from '../v2/Feedback'
import { Ltr } from '../v2/Ltr'
import { PasswordField, ProblemAlert } from './ReferenceParts'
import { PROFILE_KIND_NAMES, type RateSourceView } from './reference-view'
import { useReferenceSubmit } from './useReferenceSubmit'

// « Désactiver « Atelier Sud (fictif) » ? »: definitive, said first; what will change (AffectedList, kind
// `deactivation`); the password; the danger action last. An alert dialog: the focus starts on « Annuler », the least
// destructive action.

export function DeactivateDialog({ source, onClose, onSaved }: { source: RateSourceView; onClose: () => void; onSaved: (label: string) => void }) {
  const id = useId()
  const ts = useTs()
  const formId = `${id}-form`
  const cancelRef = useRef<HTMLButtonElement>(null)
  const write = useReferenceSubmit()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (write.busy) return
    const saved = await write.submit('rate-profile-deactivate', { profile: source.id })
    if (saved !== null) onSaved(source.label)
  }

  return <Dialog open role="alertdialog" onClose={onClose} dismissible={!write.busy} className="v2-ref__dialog" initialFocusRef={cancelRef}
    title={ts('Désactiver « {0} » ?', [source.label])}
    description={<><T>{PROFILE_KIND_NAMES[source.kind]}</T> · <T m="Taux actifs : {0}" v0={<Ltr>{String(source.chains.length)}</Ltr>} /></>}
    actions={<>
      <Button ref={cancelRef} onClick={onClose} disabled={write.busy}><T>Annuler</T></Button>
      <Button type="submit" form={formId} variant="danger" icon="lock-simple" loading={write.busy}><T>Désactiver définitivement</T></Button>
    </>}>
    <form id={formId} className="v2-ref__form" onSubmit={save} noValidate>
      <ProblemAlert problem={write.problem} problemRef={write.problemRef} />
      <Alert tone="danger" live="off" title="C’est définitif">
        <T>Une source désactivée ne peut pas être réactivée. Pour s’en servir de nouveau, il faudra créer une nouvelle source et ressaisir ses taux.</T>
      </Alert>
      <section className="v2-ref__changes" aria-labelledby={`${id}-changes`}>
        <h3 id={`${id}-changes`} className="v2-ref__changes-title"><T>Ce qui va changer</T></h3>
        <p><T>Ses taux ne serviront plus à de nouveaux calculs. Les prix approuvés avec cette source deviendront « Approbation périmée » : il faudra les recalculer avec une autre source, puis les approuver de nouveau.</T></p>
        <AffectedList change={{ kind: 'deactivation', profileId: source.id }} />
      </section>
      <Alert tone="success" live="off" title="Aucun prix en vente ne change. La source et ses taux restent dans l’historique." />
      <PasswordField id={`${id}-password`} value={write.password} onChange={write.setPassword} error={write.passwordError} inputRef={write.passwordRef} disabled={write.busy} />
    </form>
  </Dialog>
}
