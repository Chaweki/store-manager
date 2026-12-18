'use client'

import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'

// q6gi5 V2/Segmented: native radios in a labelled radiogroup, so arrow keys
// move the selection as in any radio group.
/** `lang` marks a label in its own language (a language name), shown as is, never translated. */
export type SegmentedOption = { value: string; label: string; lang?: 'en' | 'fr' | 'ar' }

type SegmentedProps = {
  label: string
  name: string
  options: SegmentedOption[]
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
}

export function Segmented({ label, name, options, value, defaultValue, onChange }: SegmentedProps) {
  const ts = useTs()
  return <div className="v2-segmented" role="radiogroup" aria-label={ts(label)}>
    {options.map((option) => <label key={option.value} className="v2-segmented__option">
      <input
        type="radio"
        className="v2-segmented__input"
        name={name}
        value={option.value}
        checked={value === undefined ? undefined : value === option.value}
        defaultChecked={value === undefined ? defaultValue === option.value : undefined}
        onChange={(event) => { if (event.currentTarget.checked) onChange?.(option.value) }}
      />
      <span lang={option.lang} dir={option.lang ? (option.lang === 'ar' ? 'rtl' : 'ltr') : undefined}>{option.lang ? option.label : <T>{option.label}</T>}</span>
    </label>)}
  </div>
}
