'use client'

import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'

import { Button, IconButton } from './Button'
import { Icon, type IconName } from './Icon'
import { classNames } from './class-names'
import { menuKeyTarget } from './keyboard'
import { T } from '../i18n/T'
import { useTs } from '../i18n/useTs'

export type MenuItem = {
  id: string
  label: string
  icon?: IconName
  /** Runs after the menu closes and focus returns to the trigger. */
  onSelect?: () => void
  href?: string
  /** Stays in the arrow-key order and is announced as unavailable, but does nothing. */
  disabled?: boolean
  /** Short text at the end of the item, for example "À venir". */
  hint?: string
  tone?: 'danger'
  separatorBefore?: boolean
}

type MenuProps = {
  /** Accessible name of the trigger and the menu, for example "Actions pour Bague Étoile". */
  label: string
  items: MenuItem[]
  /** Visible trigger text; without it the trigger is the q6gi5 icon button ("…"). */
  triggerText?: string
  /** The icon button's glyph when there is no trigger text; "…" by default. */
  triggerIcon?: IconName
  align?: 'start' | 'end'
}

/**
 * q6gi5 V2/Menu with the WAI-ARIA menu-button pattern: Enter, Space or
 * ArrowDown open on the first item and ArrowUp on the last; arrows, Home
 * and End move; Escape closes and returns focus to the trigger; Tab closes
 * and moves on; Enter and Space activate.
 */
export function Menu({ label, items, triggerText, triggerIcon = 'dots-three', align = 'end' }: MenuProps) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<(HTMLElement | null)[]>([])
  const menuId = useId()
  const ts = useTs()
  const triggerId = useId()

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus()
  }, [open, active])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function openAt(index: number) {
    setActive(index)
    setOpen(true)
  }

  function closeToTrigger() {
    setOpen(false)
    triggerRef.current?.focus()
  }

  function activate(item: MenuItem) {
    if (item.disabled) return
    closeToTrigger()
    item.onSelect?.()
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openAt(event.key === 'ArrowDown' ? 0 : items.length - 1)
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const next = menuKeyTarget(event.key, active, items.length)
    if (next !== null) {
      event.preventDefault()
      setActive(next)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeToTrigger()
    } else if (event.key === 'Tab') {
      setOpen(false)
    } else if (event.key === ' ' && items[active]?.href) {
      // Buttons activate on Space natively; links do not.
      event.preventDefault()
      itemRefs.current[active]?.click()
    }
  }

  const triggerProps = {
    ref: triggerRef,
    id: triggerId,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    onClick: () => (open ? setOpen(false) : openAt(0)),
    onKeyDown: onTriggerKeyDown,
  }

  return <div ref={rootRef} className={classNames('v2-menu', align === 'start' && 'v2-menu--start')}>
    {triggerText
      ? <Button {...triggerProps} aria-label={label === triggerText ? undefined : ts(label)}><T>{triggerText}</T></Button>
      : <IconButton {...triggerProps} icon={triggerIcon} label={ts(label)} />}
    {open && <ul className="v2-menu__list" id={menuId} role="menu" aria-labelledby={triggerId} onKeyDown={onMenuKeyDown}>
      {items.map((item, index) => {
        const content = <>
          {item.icon && <Icon name={item.icon} />}
          <span className="v2-menu__label"><T>{item.label}</T></span>
          {item.hint && <span className="v2-menu__hint"><T>{item.hint}</T></span>}
        </>
        const common = {
          role: 'menuitem',
          tabIndex: -1,
          className: classNames('v2-menu__item', item.tone === 'danger' && 'v2-menu__item--danger'),
          'aria-disabled': item.disabled || undefined,
          onFocus: () => setActive(index),
        }
        return <Fragment key={item.id}>
          {item.separatorBefore && <li role="separator" className="v2-menu__separator" />}
          <li role="none">
            {item.href
              ? <a {...common} ref={(element) => { itemRefs.current[index] = element }} href={item.disabled ? undefined : item.href} onClick={(event) => { if (item.disabled) event.preventDefault(); else closeToTrigger() }}><T>{content}</T></a>
              : <button {...common} ref={(element) => { itemRefs.current[index] = element }} type="button" onClick={() => activate(item)}><T>{content}</T></button>}
          </li>
        </Fragment>
      })}
    </ul>}
  </div>
}
