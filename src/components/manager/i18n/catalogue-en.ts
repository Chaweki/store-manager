// The Manager's interface messages, French → English: the default interface language. Every message the source shows
// is a key here, as in the Arabic catalogue (catalogue.test.ts checks both). A message's French plural endings, passed
// as values (PLURAL_ENDINGS in catalogue.ts), are left out; {n|one|other} picks the English form by the count {n}.

import { AFFECTED_EN } from './en/affected'
import { BUILT_EN } from './en/built'
import { CALCULATED_EN } from './en/calculated'
import { DIALOGS_EN } from './en/dialogs'
import { EDITOR_EN } from './en/editor'
import { PRICING_EN } from './en/pricing'
import { PRICES_EN } from './en/prices'
import { REFERENCE_EN } from './en/reference'
import { SHELL_EN } from './en/shell'
import { STORE_SETTINGS_EN } from './en/store-settings'
import { SUPPLEMENT_EN } from './en/supplement'

export { BUILT_EN }

export const MESSAGES_EN: Readonly<Record<string, string>> = {
  ...SHELL_EN, ...EDITOR_EN, ...PRICING_EN, ...CALCULATED_EN, ...STORE_SETTINGS_EN, ...BUILT_EN, ...AFFECTED_EN,
  ...DIALOGS_EN, ...PRICES_EN, ...REFERENCE_EN, ...SUPPLEMENT_EN,
}
