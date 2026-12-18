'use client'

import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'

import { IconButton } from './Button'
import { classNames } from './class-names'
import { trapFocusIndex, trapFocusIndexFrom } from './keyboard'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'

// A <details> summary is a Tab stop too (the v2 dialogs' « Détails… »).
const focusableSelector = 'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

function focusableElements(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(focusableSelector)].filter((element) => !element.hasAttribute('disabled') && element.getClientRects().length > 0)
}

type DialogProps = {
  open: boolean
  /** Called for Escape (when dismissible) and whenever the browser closes the dialog; the caller sets open to false. */
  onClose: () => void
  title: string
  description?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  /** "alertdialog" for confirmations that interrupt a task. */
  role?: 'dialog' | 'alertdialog'
  /** When false, Escape does not close the dialog; one of its actions must. */
  dismissible?: boolean
  /** Receives focus on open; defaults to the first focusable element, put the least destructive action first. */
  initialFocusRef?: RefObject<HTMLElement | null>
  className?: string
  /**
   * An icon-only × beside the title, named « Fermer », that calls onClose; disabled while
   * the dialog is not dismissible. It never takes the initial focus, which still goes to the first other focusable
   * element. Its styles are in manager-v2-calc-dialogs.css. Absent, the dialog renders exactly as before.
   */
  closeButton?: boolean
}

/**
 * The V2 dialog: showModal() renders in the top layer and makes the page
 * inert, an explicit Tab trap keeps focus inside, and focus returns to the
 * element that had it before opening.
 */
export function Dialog({ open, onClose, title, description, children, actions, role = 'dialog', dismissible = true, initialFocusRef, className, closeButton = false }: DialogProps) {
  const ts = useTs()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  const dismissibleRef = useRef(dismissible)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    onCloseRef.current = onClose
    dismissibleRef.current = dismissible
  })

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const restoreFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!dialog.open) dialog.showModal()
    // Without the × (closeRef empty), this is the first focusable element, as before.
    ;(initialFocusRef?.current ?? focusableElements(dialog).find((element) => element !== closeRef.current) ?? dialog).focus()

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // An open V2 menu inside the dialog (the « Plus » sheet's theme menu) closes first; its own handler
        // prevents the native cancel. This listener runs before React's, so it must leave that Escape alone.
        if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
        // Handled here so a non-dismissible dialog stays open; the native cancel would close it.
        event.preventDefault()
        if (dismissibleRef.current) onCloseRef.current()
      } else if (event.key === 'Tab' && dialog) {
        const items = focusableElements(dialog)
        const active = document.activeElement
        const current = items.indexOf(active as HTMLElement)
        // From an element inside that is not a stop (an alert given the focus), Tab moves on from where the focus is.
        const next = current < 0 && active instanceof HTMLElement && active !== dialog && dialog.contains(active)
          ? trapFocusIndexFrom(items.filter((item) => (active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_PRECEDING) !== 0 && !item.contains(active)).length, items.length, event.shiftKey)
          : trapFocusIndex(current, items.length, event.shiftKey)
        if (next !== null) {
          event.preventDefault()
          items[next].focus()
        }
      }
    }
    function onCancel(event: Event) {
      event.preventDefault()
      if (dismissibleRef.current) onCloseRef.current()
    }
    function onBrowserClose() {
      // The browser may still close a modal (repeated Escape without user activation); keep the caller in sync.
      // A close event that arrives while the dialog is open again is stale (React's development Strict Mode runs
      // this effect's cleanup, whose close() queues the event, then runs the effect again): ignore it.
      if (dialog?.open) return
      onCloseRef.current()
    }
    dialog.addEventListener('keydown', onKeyDown)
    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('close', onBrowserClose)
    return () => {
      dialog.removeEventListener('keydown', onKeyDown)
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('close', onBrowserClose)
      if (dialog.open) dialog.close()
      document.body.style.overflow = previousOverflow
      restoreFocusTo?.focus()
    }
  }, [open, initialFocusRef])

  return <dialog
    ref={dialogRef}
    className={classNames('v2-dialog', className)}
    role={role === 'alertdialog' ? 'alertdialog' : undefined}
    aria-modal="true"
    aria-labelledby={titleId}
    aria-describedby={description ? descriptionId : undefined}
  >
    {open && <div className="v2-dialog__content">
      {closeButton
        ? <div className="v2-dialog__header">
          <div className="v2-dialog__heading">
            <h2 className="v2-dialog__title" id={titleId}><T>{title}</T></h2>
            {description && <p className="v2-dialog__body" id={descriptionId}><T>{description}</T></p>}
          </div>
          <IconButton ref={closeRef} icon="x" label={ts('Fermer')} quiet disabled={!dismissible} onClick={onClose} className="v2-dialog__close" />
        </div>
        : <>
          <h2 className="v2-dialog__title" id={titleId}><T>{title}</T></h2>
          {description && <p className="v2-dialog__body" id={descriptionId}><T>{description}</T></p>}
        </>}
      {children}
      {actions && <div className="v2-dialog__actions"><T>{actions}</T></div>}
    </div>}
  </dialog>
}
