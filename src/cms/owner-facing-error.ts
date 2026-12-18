// A rule failure whose message was written for the owner. It never carries
// submitted values, database text or other internal detail, so Manager routes
// may return its message unchanged. Every other error is treated as unsafe.
//
// Next compiles each route into its own bundle while Payload's cached instance
// keeps the collection hooks of whichever bundle initialized it first, so a
// class identity check is unreliable. A registered symbol brand is shared.
const brand = Symbol.for('maison-ondaine.owner-facing-error')

export class OwnerFacingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OwnerFacingError'
    Object.defineProperty(this, brand, { value: true })
  }
}

// Reads only data properties, so a getter on an attacker-shaped error never runs.
export function ownerFacingMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  try {
    if (Object.getOwnPropertyDescriptor(error, brand)?.value !== true) return undefined
    const descriptor = Object.getOwnPropertyDescriptor(error, 'message')
    return descriptor && typeof descriptor.value === 'string' ? descriptor.value : undefined
  } catch { return undefined }
}
