/** ISO 4217 minor-unit digits for the currencies authorized for this store. */
export const currencyPrecision = { EUR: 2, USD: 2, AED: 2, DZD: 2 } as const
export type CurrencyCode = keyof typeof currencyPrecision

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(currencyPrecision, value)
}

/** Convert a safe integer to an exact decimal string without dividing a number. */
export function minorToDecimal(amountMinor: number, currency: CurrencyCode): `${number}` {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('Money amount must be a safe integer')
  const digits = currencyPrecision[currency]
  const units = BigInt(amountMinor)
  const absolute = units < 0n ? -units : units
  const scale = 10n ** BigInt(digits)
  const sign = units < 0n ? '-' : ''
  const fraction = digits ? `.${String(absolute % scale).padStart(digits, '0')}` : ''
  return `${sign}${absolute / scale}${fraction}` as `${number}`
}
