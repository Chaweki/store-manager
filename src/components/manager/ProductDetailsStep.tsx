'use client'

import type { ChangeEvent } from 'react'

import { fieldLimits, sceneLabel, type ProductValues } from './product-editor-model'
import { Alert } from './v2/Feedback'
import { ArabicField, SelectField, TextareaField, TextField } from './v2/Field'
import { Segmented } from './v2/Segmented'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

export type LanguageView = 'both' | 'fr' | 'ar'

type Props = {
  headingId: string
  collections: { id: number; name: string }[]
  scenes: { id: number; name: string }[]
  stableId?: string
  view: LanguageView
  onViewChange: (view: LanguageView) => void
  field: (name: keyof ProductValues) => { id: string; name: string; value: string; error?: string; onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void }
}

// The page lists published collections and most scenes; a product already in
// another one keeps it instead of silently losing its value.
const keepsOption = (options: { id: number }[], value: string) => value !== '' && !options.some((option) => String(option.id) === value)

// The details step. Scene ordering stays out: the select only
// shows the storefront's French title for each stored scene key.
export function ProductDetailsStep({ headingId, collections, scenes, stableId, view, onViewChange, field }: Props) {
  const ts = useTs()
  return <>
    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head v2-editor__panel-head--split">
        <div>
          <h2 id={headingId} tabIndex={-1} className="v2-editor__heading"><T>Textes du bijou</T></h2>
          <p><T>Le français et l’arabe sont publiés ensemble : les deux sont requis. Chaque langue garde sa direction d’écriture.</T></p>
        </div>
        <Segmented label="Langue affichée" name="language-view" value={view} onChange={(value) => onViewChange(value as LanguageView)} options={[{ value: 'fr', label: 'Français' }, { value: 'ar', label: 'العربية', lang: 'ar' }, { value: 'both', label: 'Côte à côte' }]} />
      </div>
      <div className="v2-editor__columns">
        <div className="v2-editor__language" hidden={view === 'ar'}>
          <TextField {...field('nameFr')} label="Nom du bijou" language="fr" maxLength={fieldLimits.name} counter help="Affiché dans la liste, la fiche et la vitrine." />
          <TextareaField {...field('descriptionFr')} label="Description" language="fr" maxLength={fieldLimits.description} counter help="Visible sur la fiche du bijou." />
        </div>
        <div className="v2-editor__language" hidden={view === 'fr'}>
          <ArabicField {...field('nameAr')} label="Nom du bijou" maxLength={fieldLimits.name} counter help="Saisie de droite à gauche." />
          <TextareaField {...field('descriptionAr')} label="Description" arabic maxLength={fieldLimits.description} counter help="Saisie de droite à gauche." />
        </div>
      </div>
      <Alert tone="info" live="off" title="Textes de démonstration"><T>Les textes arabes de démonstration sont à relire par un arabophone avant toute diffusion.</T></Alert>
    </section>

    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head">
        <h2 className="v2-editor__heading"><T>Classement dans la vitrine</T></h2>
        <p><T>Où le bijou apparaît dans la boutique.</T></p>
      </div>
      <div className="v2-editor__columns">
        <SelectField {...field('collection')} label="Collection">
          <option value=""><T>Choisir</T></option>
          {collections.map((item) => <option key={item.id} value={item.id} lang="fr">{item.name}</option>)}
          {keepsOption(collections, field('collection').value) && <option value={field('collection').value}><T>Collection actuelle (non proposée)</T></option>}
        </SelectField>
        <SelectField {...field('scene')} label="Scène" help="Promotions : module à venir.">
          <option value=""><T>Choisir</T></option>
          {scenes.map((item) => <option key={item.id} value={item.id} lang="fr">{sceneLabel(item.name)}</option>)}
          {keepsOption(scenes, field('scene').value) && <option value={field('scene').value}><T>Scène actuelle (non proposée)</T></option>}
        </SelectField>
      </div>
    </section>

    <section className="v2-panel v2-editor__panel">
      <div className="v2-editor__panel-head">
        <h2 className="v2-editor__heading"><T>Référence</T></h2>
      </div>
      <div className="v2-editor__columns">
        <TextField {...field('slug')} ltr label="Référence (adresse de la fiche)" maxLength={fieldLimits.slug} counter placeholder="bague-etoile" spellCheck={false} autoCapitalize="none" autoCorrect="off" help={stableId ? 'Minuscules, chiffres et tirets. La changer change l’adresse de la fiche à la prochaine publication.' : 'Minuscules, chiffres et tirets. Proposée depuis le nom français, modifiable.'} />
        <TextField ltr label="Identifiant interne" value={stableId ?? ''} placeholder={ts("Attribué à l’enregistrement (DEMO-CMS-…)")} readOnly help="Lecture seule. Ne change jamais." />
      </div>
    </section>
  </>
}
