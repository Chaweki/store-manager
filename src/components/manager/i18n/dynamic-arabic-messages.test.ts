// Language consistency: messages that reach <T> as values, so the catalogue test, which reads literal texts, cannot see
// them. The product history shows the restore route's answer and its own messages through <T>{message}</T>, and the
// editor its save failures; without this test an Arabic page showed ten of them in French.
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { RESTORE_TEXTS } from '@/cms/product-write-answers'

import { lostResponseMessage, recognizedServerMessages, saveFailure } from '../product-editor-errors'
import { DYNAMIC_MESSAGES } from './dynamic-messages'
import { arabicOf } from './translate'

const historyMessages = () => {
  const source = readFileSync(path.join(process.cwd(), 'src/components/manager/VersionHistory.tsx'), 'utf8')
  // The quoted texts of each setMessage(…) call; a sentence, not a type name such as 'string'.
  return [...source.matchAll(/setMessage\(([^\n]*)\)/g)].flatMap((call) => [...call[1].matchAll(/'([^']*)'/g)].map((text) => text[1]).filter((text) => text.length > 12))
}

describe('Arabic for messages given to <T> as values', () => {
  it('reads the history messages from VersionHistory.tsx', () => {
    expect(historyMessages()).toEqual([
      'La restauration n’a pas pu être confirmée. Rechargez avant de réessayer.',
      'Version restaurée en brouillon. La vitrine reste inchangée jusqu’à publication.',
      'Réponse non reçue : la restauration n’est pas confirmée. Rechargez avant de réessayer.',
    ])
  })

  it('gives every restore answer, history message and save failure its Arabic, listed as a dynamic message', () => {
    const shown = new Set<string>([
      ...Object.values(RESTORE_TEXTS),
      ...historyMessages(),
      lostResponseMessage,
      ...Object.values(recognizedServerMessages).map((failure) => failure.message),
      ...[400, 401, 403, 404, 409, 413, 422, 429, 500, 503].map((status) => saveFailure(status, null).message),
    ])
    const missing = [...shown].filter((message) => arabicOf(message) === null)
    expect(missing).toEqual([])
    const dynamic = new Set(DYNAMIC_MESSAGES)
    for (const message of [...Object.values(RESTORE_TEXTS), ...historyMessages(), lostResponseMessage]) expect(dynamic.has(message), message).toBe(true)
  })
})
