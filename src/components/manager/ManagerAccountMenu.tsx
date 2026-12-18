'use client'

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

import { useLogout } from './LogoutButton'
import { sessionNote } from './shell-navigation'
import { Icon } from './v2/Icon'
import { menuKeyTarget } from './v2/keyboard'
import { T } from './i18n/T'
import { useTs } from './i18n/useTs'

/**
 * The top bar's account menu: "Propriétaire" with a caret on desktop, a
 * user-circle button below 1024 px. Its content: the session
 * note and "Se déconnecter". Keyboard follows the V2 Menu (menu-button
 * pattern): Enter, Space or the arrows open it on the item, Escape returns to
 * the trigger, Tab closes it.
 */
export function ManagerAccountMenu() {
  const ts = useTs()
  const [open, setOpen] = useState(false)
  const { logout, busy, error } = useLogout()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const noteId = useId()
  const triggerId = useId()

  useEffect(() => {
    if (open) itemRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function closeToTrigger() {
    setOpen(false)
    triggerRef.current?.focus()
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    // One item: every move key lands on it.
    if (menuKeyTarget(event.key, 0, 1) !== null) {
      event.preventDefault()
      itemRef.current?.focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeToTrigger()
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  function signOut() {
    if (busy) return
    closeToTrigger()
    void logout()
  }

  return <div ref={rootRef} className="v2-account">
    <button
      ref={triggerRef}
      id={triggerId}
      type="button"
      className="v2-account__trigger"
      aria-label={ts(sessionNote.title)}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={onTriggerKeyDown}
    >
      <span className="v2-account__avatar"><Icon name="user" size={16} /></span>
      <span className="v2-account__label"><T>Propriétaire</T></span>
      <Icon name="caret-down" size={14} className="v2-account__caret" />
      <Icon name="user-circle" size={22} className="v2-account__compact" />
    </button>
    {/* A failed sign-out stays shown below the trigger after the menu closed; re-opened, the menu sits under it, not over it. */}
    {(open || error) && <div className="v2-account__popover">
      {error && <p role="alert" className="v2-shell__error v2-account__error"><T>{error}</T></p>}
      {open && <div className="v2-account__panel">
        <p className="v2-account__note" id={noteId}>
          <strong><T>{sessionNote.title}</T></strong>{' '}
          <span><T>{sessionNote.detail}</T></span>
        </p>
        <ul className="v2-account__menu" id={menuId} role="menu" aria-labelledby={triggerId} aria-describedby={noteId} onKeyDown={onMenuKeyDown}>
          <li role="none">
            <button ref={itemRef} type="button" role="menuitem" tabIndex={-1} className="v2-menu__item" aria-disabled={busy || undefined} onClick={signOut}>
              <Icon name="sign-out" />
              <span className="v2-menu__label"><T>Se déconnecter</T></span>
            </button>
          </li>
        </ul>
      </div>}
    </div>}
  </div>
}
