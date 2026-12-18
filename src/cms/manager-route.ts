import type { NextRequest } from 'next/server'

import { ownerSession } from './session'

// Manager API error boundary. Database and library errors can carry SQL and
// submitted values, so a route returns only the owner-facing rule messages and
// the static texts below, and logs static event names.
//
// No Payload here. The former mapping of Payload's ValidationError and
// of failed Payload operations (`ruleOrValidationFailure`, `productFailure`)
// had no runtime caller left once every Manager write became native; its
// test-only copy went with the Payload tests.

export const invalidFields = 'Some product fields are invalid. Please check your entries.'
export const duplicateSlug = 'This URL identifier is already used by another product. Check the product list before trying again.'
const unavailable = 'The Manager is temporarily unavailable. Please try again.'

type Session = NonNullable<Awaited<ReturnType<typeof ownerSession>>>

export function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

// The owner check reads the database; its failure must not reach Next's error log.
export async function checkedOwnerSession(): Promise<Session | null | Response> {
  try {
    return await ownerSession()
  } catch {
    console.error('Manager owner session check failed')
    return jsonError(unavailable, 500)
  }
}

export async function multipartForm(request: Pick<NextRequest, 'formData'>): Promise<FormData | null> {
  try { return await request.formData() } catch { return null }
}
