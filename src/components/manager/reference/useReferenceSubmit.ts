'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { LABEL_ERRORS, REFERENCE_PROBLEMS } from './reference-view'
import { referenceWrite, type ReferenceWriteBodies, type ReferenceWriteOperation, type ReferenceWriteStatus } from './reference-write'

// One reference dialog's submission: the password, the one request sequence (reference-write.ts), and
// the answer. Nothing is retried: a refusal shows its problem at the top of the dialog and empties the password;
// the owner starts again. While a submission runs, a second one is ignored (the button shows its loading state).

export type ReferenceProblemStatus = Exclude<ReferenceWriteStatus, 'saved'>

export interface ReferenceSubmit {
  readonly password: string
  readonly setPassword: (value: string) => void
  /** The password's own error before sending (« Saisissez votre mot de passe. »). */
  readonly passwordError: string | undefined
  readonly busy: boolean
  readonly problem: ReferenceProblemStatus | null
  readonly passwordRef: RefObject<HTMLInputElement | null>
  readonly problemRef: RefObject<HTMLDivElement | null>
  /** Sends `body` once; resolves to the saved id, or null after a refusal (shown) or while another submission runs. */
  readonly submit: <O extends ReferenceWriteOperation>(operation: O, body: ReferenceWriteBodies[O]) => Promise<number | null>
  /** Marks the password missing, without sending anything. */
  readonly requirePassword: () => boolean
}

/** The password's error before sending (catalogued with the reference texts). */
export const PASSWORD_REQUIRED = LABEL_ERRORS.password

export function useReferenceSubmit(): ReferenceSubmit {
  const [password, setPasswordValue] = useState('')
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<ReferenceProblemStatus | null>(null)
  // The attempt's number: the focus moves once per refusal, even when the same refusal comes twice.
  const [attempt, setAttempt] = useState(0)
  const running = useRef(false)
  const passwordRef = useRef<HTMLInputElement>(null)
  const problemRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (problem === null) return
    if (REFERENCE_PROBLEMS[problem].focusPassword) passwordRef.current?.focus()
    else problemRef.current?.focus()
  }, [problem, attempt])

  const setPassword = useCallback((value: string) => {
    setPasswordValue(value)
    setPasswordError(undefined)
  }, [])

  const requirePassword = useCallback(() => {
    if (password !== '') return true
    setPasswordError(PASSWORD_REQUIRED)
    passwordRef.current?.focus()
    return false
  }, [password])

  const submit = useCallback(async <O extends ReferenceWriteOperation>(operation: O, body: ReferenceWriteBodies[O]): Promise<number | null> => {
    if (running.current) return null
    if (password === '') {
      setPasswordError(PASSWORD_REQUIRED)
      passwordRef.current?.focus()
      return null
    }
    running.current = true
    setBusy(true)
    setProblem(null)
    try {
      const outcome = await referenceWrite(operation, body, password)
      // The password is never kept: emptied after every attempt, saved or not.
      setPasswordValue('')
      if (outcome.status === 'saved') return outcome.id
      setProblem(outcome.status)
      setAttempt((value) => value + 1)
      return null
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [password])

  return { password, setPassword, passwordError, busy, problem, passwordRef, problemRef, submit, requirePassword }
}
