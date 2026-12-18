'use client'

import { useId, useState, type ChangeEvent, type ComponentPropsWithRef, type ReactNode } from 'react'

import { Tag } from './Badge'
import { Icon } from './Icon'
import { classNames } from './class-names'
import { T } from '../i18n/T'

// V2 fields: label always visible above the control, v2-line-strong
// border, help text below; an error gives a 2 px v2-danger border, an icon and
// a message linked through aria-describedby. Focusing the first error is the
// calling form's job. Fields are presentational: they parse nothing.
//
// An entry keeps its own direction whatever the interface language. A French field is
// lang="fr", left to right; an Arabic field lang="ar", right to left; e-mail, URL, telephone, password, money and
// fields marked `ltr` (identifiers, references, codes) are left to right; a search follows what is typed.

/** The language and direction of an entry: its own, never the interface's. */
export function entryDirection({ language, arabic = false, ltr = false, type = 'text' }: { language?: 'fr' | 'ar'; arabic?: boolean; ltr?: boolean; type?: string }): { lang?: 'fr' | 'ar'; dir?: 'ltr' | 'rtl' } {
  if (arabic) return { lang: 'ar', dir: 'rtl' }
  if (language === 'fr') return { lang: 'fr', dir: 'ltr' }
  return ltr || type !== 'text' ? { dir: 'ltr' } : {}
}

type FieldFrameProps = {
  label: string
  /** Shows the FR or AR tag of a localized field. */
  language?: 'fr' | 'ar'
  help?: string
  error?: string
  /** Shows "length / maxLength" above the control when maxLength is set. */
  counter?: boolean
  className?: string
}

type Ids = { control: string; message: string; counter: string; suffix: string }

function useFieldIds(id?: string): Ids {
  const generated = useId()
  const control = id ?? `v2-field-${generated}`
  return { control, message: `${control}-message`, counter: `${control}-counter`, suffix: `${control}-suffix` }
}

function describedBy(ids: Ids, { help, error, counter, suffix }: { help?: string; error?: string; counter: boolean; suffix?: boolean }) {
  return classNames((error || help) && ids.message, counter && ids.counter, suffix && ids.suffix) || undefined
}

function FieldFrame({ ids, label, language, help, error, counterText, disabled, className, children }: FieldFrameProps & { ids: Ids; counterText?: string; disabled?: boolean; children: ReactNode }) {
  return <div className={classNames('v2-field', className)} data-invalid={error ? '' : undefined} data-disabled={disabled ? '' : undefined}>
    <div className="v2-field__label-row">
      <label className="v2-field__label" htmlFor={ids.control}><T>{label}</T>{language && <Tag lang={language} />}</label>
      {counterText && <span className="v2-field__counter" id={ids.counter} dir="ltr"><T>{counterText}</T></span>}
    </div>
    {children}
    {error
      ? <p className="v2-field__help" id={ids.message}><Icon name="warning-circle" size={14} /><T>{error}</T></p>
      : help && <p className="v2-field__help" id={ids.message}><T>{help}</T></p>}
  </div>
}

function useLength(value: unknown, defaultValue: unknown) {
  const [length, setLength] = useState(() => String(defaultValue ?? '').length)
  const current = value === undefined ? length : String(value ?? '').length
  return [current, (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setLength(event.currentTarget.value.length)] as const
}

type InputProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'className' | 'lang' | 'dir'> & FieldFrameProps & {
  type?: 'text' | 'email' | 'url' | 'tel' | 'password'
  /** An identifier, a reference or a code, left to right in either interface direction. */
  ltr?: boolean
}

function InputField({ label, language, help, error, counter = false, className, id, arabic = false, ltr = false, type = 'text', ...input }: InputProps & { arabic?: boolean }) {
  const ids = useFieldIds(id)
  const [length, trackLength] = useLength(input.value, input.defaultValue)
  const showCounter = counter && input.maxLength !== undefined
  return <FieldFrame ids={ids} label={label} language={language} help={help} error={error} disabled={input.disabled} className={className} counterText={showCounter ? `${length} / ${input.maxLength}` : undefined}>
    <div className="v2-field__box">
      <input {...input} id={ids.control} type={type} {...entryDirection({ language, arabic, ltr, type })} className="v2-field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(ids, { help, error, counter: showCounter })} onChange={(event) => { trackLength(event); input.onChange?.(event) }} />
    </div>
  </FieldFrame>
}

/** The V2 text field. */
export function TextField(props: InputProps) {
  return <InputField {...props} />
}

/** The V2 Arabic field: right-to-left entry in Readex Pro, whatever the interface language. */
export function ArabicField({ language = 'ar', ...props }: InputProps) {
  return <InputField {...props} language={language} arabic />
}

type TextareaProps = Omit<ComponentPropsWithRef<'textarea'>, 'className' | 'lang' | 'dir'> & FieldFrameProps & { arabic?: boolean }

/** The V2 textarea, French or Arabic. */
export function TextareaField({ label, language, help, error, counter = false, className, id, arabic = false, ...textarea }: TextareaProps) {
  const ids = useFieldIds(id)
  const [length, trackLength] = useLength(textarea.value, textarea.defaultValue)
  const showCounter = counter && textarea.maxLength !== undefined
  return <FieldFrame ids={ids} label={label} language={language ?? (arabic ? 'ar' : undefined)} help={help} error={error} disabled={textarea.disabled} className={className} counterText={showCounter ? `${length} / ${textarea.maxLength}` : undefined}>
    <div className="v2-field__box v2-field__box--multiline">
      <textarea {...textarea} id={ids.control} {...entryDirection({ language, arabic })} className="v2-field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(ids, { help, error, counter: showCounter })} onChange={(event) => { trackLength(event); textarea.onChange?.(event) }} />
    </div>
  </FieldFrame>
}

type SelectProps = Omit<ComponentPropsWithRef<'select'>, 'className'> & Omit<FieldFrameProps, 'counter'>

/** The V2 select: a native select with the design's caret. */
export function SelectField({ label, language, help, error, className, id, children, ...select }: SelectProps) {
  const ids = useFieldIds(id)
  return <FieldFrame ids={ids} label={label} language={language} help={help} error={error} disabled={select.disabled} className={className}>
    <div className="v2-field__box v2-field__box--select">
      <select {...select} id={ids.control} className="v2-field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(ids, { help, error, counter: false })}>{children}</select>
      <Icon name="caret-down" size={18} className="v2-field__icon" />
    </div>
  </FieldFrame>
}

type MoneyProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'className' | 'inputMode'> & Omit<FieldFrameProps, 'counter' | 'language'> & { currency: string }

/**
 * The V2 money field: a decimal text input with the currency code the
 * caller supplies as a suffix. It converts and validates nothing; price
 * parsing stays in the server code.
 */
export function MoneyField({ label, help, error, className, id, currency, ...input }: MoneyProps) {
  const ids = useFieldIds(id)
  return <FieldFrame ids={ids} label={label} help={help} error={error} disabled={input.disabled} className={className}>
    <div className="v2-field__box">
      <input autoComplete="off" {...input} id={ids.control} type="text" inputMode="decimal" dir="ltr" className="v2-field__input v2-field__input--money" aria-invalid={error ? true : undefined} aria-describedby={describedBy(ids, { help, error, counter: false, suffix: true })} />
      <span className="v2-field__suffix" id={ids.suffix}><T>{currency}</T></span>
    </div>
  </FieldFrame>
}

type SearchProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'className'> & Omit<FieldFrameProps, 'counter' | 'language'>

/** The V2 search field. */
export function SearchField({ label, help, error, className, id, ...input }: SearchProps) {
  const ids = useFieldIds(id)
  return <FieldFrame ids={ids} label={label} help={help} error={error} disabled={input.disabled} className={className}>
    <div className="v2-field__box">
      <Icon name="magnifying-glass" size={18} className="v2-field__icon" />
      <input dir="auto" {...input} id={ids.control} type="search" className="v2-field__input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(ids, { help, error, counter: false })} />
    </div>
  </FieldFrame>
}
