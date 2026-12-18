'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

import { Alert } from './v2/Feedback'

// "Erreur serveur". The message takes focus when it appears, so
// keyboard and screen-reader users land on it. In detail:
// - the focused group is named by the title and described by the text;
// - the alert inside is not a live region, so the focus move is the one announcement;
// - the page keys this component per server render, so a retry that fails again
//   mounts a new message, which takes focus and is announced again.
export function ProductListError({ title, actions, children }: { title: string; actions: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => { ref.current?.focus() }, [])
  return <div ref={ref} className="v2-list__error" tabIndex={-1} role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
    <Alert tone="danger" title={title} live="off" titleId={`${id}-title`} textId={`${id}-text`} actions={actions}>{children}</Alert>
  </div>
}
