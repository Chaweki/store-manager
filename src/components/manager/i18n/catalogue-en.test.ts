import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import { ManagerLanguageProvider } from '../useManagerLanguage'
import { BUILT_AR, MESSAGES_AR, PLURAL_ENDINGS } from './catalogue'
import { BUILT_EN, MESSAGES_EN } from './catalogue-en'
import { T } from './T'
import { choicesOf, englishOf, placeholdersOf, translateText } from './translate'

// English is the default interface language. It holds the same messages as the Arabic catalogue (catalogue.test.ts
// checks those against the source), keeps every value of the French except plural endings, and picks its own plural
// forms with {n|one|other}.

const inEnglish = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(ManagerLanguageProvider, { language: 'en' }, node))

describe('English catalogue', () => {
  it('holds exactly the messages of the Arabic catalogue, built templates included', () => {
    const arabic = Object.keys(MESSAGES_AR).sort()
    expect(Object.keys(MESSAGES_EN).sort()).toEqual(arabic)
    expect(Object.keys(BUILT_EN).sort()).toEqual(Object.keys(BUILT_AR).sort())
  })

  it('gives each message English text with every value of the French, except listed plural endings', () => {
    for (const [french, english] of Object.entries(MESSAGES_EN)) {
      expect(english.trim(), french).not.toBe('')
      expect(english, french).not.toMatch(/[؀-ۿ]/)
      expect(english, french).not.toMatch(/[«»]/)
      const endings = Object.hasOwn(PLURAL_ENDINGS, french) ? PLURAL_ENDINGS[french] : []
      const wanted = placeholdersOf(french).filter((index) => !endings.includes(index))
      expect([...new Set(placeholdersOf(english))], french).toEqual([...new Set(wanted)])
      for (const index of choicesOf(english)) expect(wanted, `${french}: a plural choice counts a value of the message`).toContain(index)
      // No brace is left once placeholders and choices are taken out.
      expect(english.replace(/\{\d+\|[^|{}]*\|[^|{}]*\}/g, '').replace(/\{\d+\}/g, ''), french).not.toMatch(/[{}]/)
    }
  })

  it('translates messages and labels, and French values the code puts in', () => {
    expect(englishOf('Collections')).toBe('Collections')
    expect(translateText('en', 'Hier')).toBe('Yesterday')
    expect(translateText('fr', 'Hier')).toBe('Hier')
  })

  it('picks the English plural from the count, including zero', () => {
    expect(translateText('en', '0 bijou')).toBe('0 pieces')
    expect(translateText('en', '1 bijou')).toBe('1 piece')
    expect(translateText('en', '6 bijoux')).toBe('6 pieces')
  })

  it('reads two values separated by a single space where each is a catalogued phrase', () => {
    expect(translateText('en', '3 autres sessions ont été déconnectées. Cette session reste ouverte.')).toBe('3 other sessions were signed out. This session stays open.')
    expect(translateText('en', '1 autre session a été déconnectée. Cette session reste ouverte.')).toBe('1 other session was signed out. This session stays open.')
  })

  it('translates the listed phrases the code puts inside a built sentence, never a name in their place', () => {
    expect(translateText('en', 'Examiner la façon…')).toBe('Review the making charge…')
    expect(translateText('en', 'Examiner le frais 2…')).toBe('Review charge 2…')
    expect(translateText('en', 'Examen de la façon enregistré pour la révision 3. Rechargez la page pour voir l’évaluation à jour.'))
      .toBe('Review of the making charge saved for revision 3. Reload the page to see the updated assessment.')
    expect(translateText('en', 'Remplacer l’examen du frais 2…')).toBe('Replace the review of charge 2…')
    // A one-word pattern never takes a name: « Examiner Bague Étoile… » is not a review label, so it stays as it is.
    expect(translateText('en', 'Examiner Bague Étoile…')).toBe('Examiner Bague Étoile…')
    expect(translateText('en', 'Mes photos')).toBe('Mes photos')
  })

  it('renders through <T>: English text, values isolated, and French still marked where no English exists', () => {
    expect(inEnglish(createElement(T, { m: 'Modifié {0}', v0: 'today at 10:42 AM' }))).toBe('Modified <bdi>today at 10:42 AM</bdi>')
    // Not catalogued and French: shown in French, marked so a screen reader reads it as French.
    expect(inEnglish(createElement(T, null, 'Un texte absent du catalogue'))).toBe('<span lang="fr" dir="ltr">Un texte absent du catalogue</span>')
    // Not catalogued, written in English by the code: not marked French.
    expect(inEnglish(createElement(T, null, 'Today, 10:42 AM'))).toBe('Today, 10:42 AM')
  })
})
