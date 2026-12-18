'use client'

import { useId, useRef, useState, type FormEvent } from 'react'

import type { ProfileKind } from '../../../domain/calculated-price-draft-v2'
import { T } from '../i18n/T'
import { Button } from '../v2/Button'
import { Choice, ChoiceGroup } from '../v2/Choice'
import { Dialog } from '../v2/Dialog'
import { TextField } from '../v2/Field'
import { Icon } from '../v2/Icon'
import { PasswordField, ProblemAlert } from './ReferenceParts'
import { checkSourceLabel, LABEL_ERRORS, PROFILE_KIND_CHOICES, PROFILE_KIND_ORDER } from './reference-view'
import { useReferenceSubmit } from './useReferenceSubmit'

// « Ajouter une source de taux »: a name, a type (none chosen in advance),
// the password. The name is checked in the page before anything is sent (stored form, free among the active sources
// whatever its case); the route checks again and a name taken meanwhile comes back as a conflict.

export function AddSourceDialog({ activeLabels, onClose, onSaved }: { activeLabels: readonly string[]; onClose: () => void; onSaved: (label: string) => void }) {
  const id = useId()
  const formId = `${id}-form`
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<ProfileKind | null>(null)
  const [errors, setErrors] = useState<{ readonly label?: string; readonly kind?: string }>({})
  const labelRef = useRef<HTMLInputElement>(null)
  const firstKindRef = useRef<HTMLInputElement>(null)
  const write = useReferenceSubmit()

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (write.busy) return
    const checked = checkSourceLabel(label, activeLabels)
    setErrors({ label: checked.ok ? undefined : checked.message, kind: kind ? undefined : LABEL_ERRORS.kind })
    if (!checked.ok) return labelRef.current?.focus()
    if (!kind) return firstKindRef.current?.focus()
    if (!write.requirePassword()) return
    const saved = await write.submit('rate-profile-create', { kind, label: checked.label })
    if (saved !== null) onSaved(checked.label)
  }

  return <Dialog open onClose={onClose} dismissible={!write.busy} className="v2-ref__dialog" initialFocusRef={labelRef}
    title="Ajouter une source de taux"
    description="Une source regroupe les taux que vous utilisez, par exemple ceux de votre banque. Vous ajouterez ses taux ensuite."
    actions={<>
      <Button onClick={onClose} disabled={write.busy}><T>Annuler</T></Button>
      <Button type="submit" form={formId} variant="primary" icon="plus" loading={write.busy}><T>Ajouter la source</T></Button>
    </>}>
    <form id={formId} className="v2-ref__form" onSubmit={save} noValidate>
      <ProblemAlert problem={write.problem} problemRef={write.problemRef} />
      <TextField ref={labelRef} id={`${id}-label`} name="label" label="Nom de la source" autoComplete="off" required value={label} error={errors.label}
        help="Le nom que vous verrez dans vos calculs et dans le texte d’approbation."
        onChange={(event) => { setLabel(event.currentTarget.value); setErrors((current) => ({ ...current, label: undefined })) }} />
      <div className="v2-ref__kinds" data-invalid={errors.kind ? '' : undefined}>
        <ChoiceGroup legend="Type de source" className="v2-ref__kind-grid">
          {PROFILE_KIND_ORDER.map((option, index) => <Choice key={option} ref={index === 0 ? firstKindRef : undefined} name={`${id}-kind`} value={option}
            checked={kind === option} onChange={() => { setKind(option); setErrors((current) => ({ ...current, kind: undefined })) }}
            title={PROFILE_KIND_CHOICES[option].title} description={PROFILE_KIND_CHOICES[option].description} />)}
        </ChoiceGroup>
        {errors.kind
          ? <p className="v2-field__help v2-ref__group-error" role="alert"><Icon name="warning-circle" size={14} /><T>{errors.kind}</T></p>
          : <p className="v2-field__help"><T>Le type sert à vous repérer et figure dans le texte d’approbation. Il ne change aucun calcul.</T></p>}
      </div>
      <PasswordField id={`${id}-password`} value={write.password} onChange={write.setPassword} error={write.passwordError} inputRef={write.passwordRef} disabled={write.busy} />
    </form>
  </Dialog>
}
