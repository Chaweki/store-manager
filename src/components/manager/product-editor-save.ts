import { saveFailure, uncertainSave, type SaveFailure } from './product-editor-errors'

export type SaveOutcome = { ok: true; id: number; updatedAt?: string; revision?: string } | ({ ok: false } & SaveFailure)

/** Sends the form to the existing product routes: POST to create, PUT to edit. It reports what the server answered and claims nothing else. */
export async function saveProduct(productId: number | undefined, body: FormData, nonceRequired = false): Promise<SaveOutcome> {
  const path = productId ? `/manager/api/products/${productId}` : '/manager/api/products'
  const method = productId ? 'PUT' : 'POST'
  let response: Response | null
  if (nonceRequired) {
    // Serialize once: the nonce and write must cover identical multipart bytes,
    // including the browser-generated boundary.
    let encoded: Request
    try { encoded = new Request(new URL(path, window.location.origin), { method, body }) }
    catch { return { ok: false, ...uncertainSave } }
    const type = encoded.headers.get('content-type')
    if (!type) return { ok: false, ...uncertainSave }
    const bytes = await encoded.arrayBuffer().catch(() => null)
    if (!bytes) return { ok: false, ...uncertainSave }
    const issued = await fetch(path, { method, credentials: 'same-origin', headers: { 'content-type': type, 'x-djs-nonce-issue': '1' }, body: bytes }).catch(() => null)
    const token = await issued?.json().catch(() => null) as { nonce?: unknown; error?: unknown } | null
    if (!issued || !token) return { ok: false, ...uncertainSave }
    if (!issued.ok || typeof token.nonce !== 'string') return { ok: false, ...saveFailure(issued.status, token.error) }
    response = await fetch(path, { method, credentials: 'same-origin', headers: { 'content-type': type, 'x-djs-nonce': token.nonce }, body: bytes }).catch(() => null)
  } else {
    response = await fetch(path, { method, credentials: 'same-origin', body }).catch(() => null)
  }
  const result = await response?.json().catch(() => null) as { id?: unknown; updatedAt?: unknown; revision?: unknown; error?: unknown } | null
  // A lost response does not mean nothing was saved; never claim either outcome.
  if (!response || !result) return { ok: false, ...uncertainSave }
  if (response.ok && typeof result.id === 'number') return { ok: true, id: result.id, ...(typeof result.updatedAt === 'string' ? { updatedAt: result.updatedAt } : {}), ...(typeof result.revision === 'string' ? { revision: result.revision } : {}) }
  if (response.ok) return { ok: false, ...uncertainSave }
  return { ok: false, ...saveFailure(response.status, result.error) }
}
