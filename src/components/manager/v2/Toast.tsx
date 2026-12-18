'use client'

import { useEffect, useRef, useState } from 'react'

import { Icon } from './Icon'
import { classNames } from './class-names'
import { Content } from '../i18n/Content'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'

export type ToastTone = 'success' | 'error'

export type ToastMessage = {
  id: string
  tone: ToastTone
  /** Shown exactly as given: a toast never states an outcome its caller did not confirm. */
  message: string
  /** A store name the message holds as {0}, shown as entered (never translated). */
  name?: string
  /** Display time in ms (the homepage editor's « Annuler » toast stays 8 s); 6 s by default. */
  duration?: number
  action?: { label: string; onClick: () => void }
}

type ToastViewProps = {
  tone: ToastTone
  message: string
  name?: string
  actionLabel?: string
  onAction?: () => void
  onClose?: () => void
  className?: string
}

/** The V2 toast, success and error ("Toast · erreur"): icon, sentence, optional action, close. */
export function ToastView({ tone, message, name, actionLabel, onAction, onClose, className }: ToastViewProps) {
  const ts = useTs()
  return <div className={classNames('v2-toast', className)}>
    <Icon name={tone === 'success' ? 'check-circle' : 'warning-circle'} size={20} className={`v2-toast__icon--${tone}`} />
    <p className="v2-toast__message">{name === undefined ? <T>{message}</T> : <T m={message} v0={<Content>{name}</Content>} />}</p>
    {actionLabel && <button type="button" className="v2-toast__action" onClick={onAction}><T>{actionLabel}</T></button>}
    <button type="button" className="v2-toast__close" aria-label={ts('Fermer la notification')} onClick={onClose}><Icon name="x" /></button>
  </div>
}

/** Default display time from C7YKdh: 6 s, paused while hovered or focused. */
export const toastDuration = 6000

function TimedToast({ toast, onDismiss }: { toast: ToastMessage; onDismiss: (id: string) => void }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const remaining = useRef(toast.duration ?? toastDuration)
  const dismissRef = useRef(onDismiss)
  const rootRef = useRef<HTMLDivElement>(null)
  // The element focus came from, so dismissing a focused toast does not drop focus on the page body.
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const paused = hovered || focused

  useEffect(() => { dismissRef.current = onDismiss })

  useEffect(() => {
    if (paused) return
    const started = Date.now()
    const timer = window.setTimeout(() => dismissRef.current(toast.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [paused, toast.id])

  function dismiss() {
    const target = returnFocusRef.current
    if (target?.isConnected && rootRef.current?.contains(document.activeElement)) target.focus()
    onDismiss(toast.id)
  }

  return <div
    ref={rootRef}
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)}
    onFocus={(event) => {
      setFocused(true)
      if (!event.currentTarget.contains(event.relatedTarget)) returnFocusRef.current = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
    }}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
    onKeyDown={(event) => { if (event.key === 'Escape') dismiss() }}
  >
    <ToastView tone={toast.tone} message={toast.message} name={toast.name} actionLabel={toast.action?.label} onAction={() => { toast.action?.onClick(); dismiss() }} onClose={dismiss} />
  </div>
}

/**
 * The polite live region for toasts, placed in the bottom corner (e0pEb9).
 * Render it once and keep it mounted, empty or not, so screen readers
 * announce each toast added to it.
 */
export function ToastRegion({ toasts, onDismiss, label = 'Notifications' }: { toasts: ToastMessage[]; onDismiss: (id: string) => void; label?: string }) {
  const ts = useTs()
  return <div className="v2-toast-region" role="status" aria-live="polite" aria-label={ts(label)}>
    {toasts.map((toast) => <TimedToast key={toast.id} toast={toast} onDismiss={onDismiss} />)}
  </div>
}
