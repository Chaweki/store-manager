import { currencyEntry } from './currency-registry'
import { formatScaled } from './exact-rational'
import type { Locale, Money } from './types'

// The exponent and the per-locale display come from the currency registry (fr-FR and en-GB symbol, ar-u-nu-latn
// name). The output is byte for byte the one from before the registry (src/domain/money-registry.test.ts).
export function formatMoney(money: Money, locale: Locale): string {
  const entry = currencyEntry(money.currency)
  const { tag, currencyDisplay } = entry.display[locale]
  const digits = entry.exponent
  if (!Number.isSafeInteger(money.amountMinor)) throw new RangeError('Money amount must be a safe integer')
  const whole = money.amountMinor % 10 ** digits === 0
  const formatter = new Intl.NumberFormat(tag, {
    style: 'currency', currency: money.currency, currencyDisplay,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  })
  // ECMA-402 accepts exact decimal strings; the ES2022 TypeScript library omits that overload.
  const format = formatter.format as (value: number | `${number}`) => string
  return format(formatScaled(BigInt(money.amountMinor), digits) as `${number}`).replace(/ /g, ' ')
}
