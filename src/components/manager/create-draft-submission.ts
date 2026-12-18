export const pendingKey = 'djs-create-pending-operation-v1'
export const legacyPendingKey = 'djs-create-pending-slug'
export const createEndpoint = '/manager/api/products'
const fields = ['slug', 'nameFr', 'nameAr', 'descriptionFr', 'descriptionAr'] as const

type Created = { productId: number; stableId: string }
type Pending = { operationId: string; slug: string }
type Snapshot = Record<typeof fields[number], string>
// Draft content stays in memory; only the operation identity survives reload.
const snapshots = new Map<string, Snapshot>()
export type CreateResult =
  | { state: 'created'; product: Created }
  | { state: 'uncertain'; slug: string }
  | { state: 'blocked'; slug: string }
  | { state: 'conflict' }
  | { state: 'slug-mismatch' }
  | { state: 'unavailable' }
  | { state: 'prepare-failed' }
type StorageAccess = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function parsePending(value: string): Pending | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || !('operationId' in parsed) || typeof parsed.operationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(parsed.operationId) || !('slug' in parsed) || typeof parsed.slug !== 'string' || Object.keys(parsed).length !== 2) return null
    return { operationId: parsed.operationId, slug: parsed.slug }
  } catch { return null }
}

/** Retain the exact operation and payload until a confirmed receipt or explicit abandonment. */
export async function submitDraft(form: FormData, origin: string, storage: StorageAccess, send: typeof fetch, onPending: (value: string) => void, retry = false): Promise<CreateResult> {
  let dispatched = false
  let pending = ''
  try {
    const legacy = storage.getItem(legacyPendingKey)
    if (legacy !== null) return { state: 'blocked', slug: legacy }
    const existing = storage.getItem(pendingKey)
    if (existing && !retry) return { state: 'blocked', slug: existing }
    if (retry) {
      if (!existing || !parsePending(existing)) return { state: 'unavailable' }
      pending = existing
    } else {
      if (fields.some(key => form.getAll(key).length !== 1 || typeof form.get(key) !== 'string')) return { state: 'prepare-failed' }
      const operationId = crypto.randomUUID()
      snapshots.set(operationId, Object.fromEntries(fields.map(key => [key, form.get(key)])) as Snapshot)
      pending = JSON.stringify({ operationId, slug: form.get('slug') })
      storage.setItem(pendingKey, pending)
      onPending(pending)
    }
    const operation = parsePending(pending)
    if (!operation) return { state: 'unavailable' }
    if (retry && form.has('slug') && (form.getAll('slug').length !== 1 || form.get('slug') !== operation.slug)) return { state: 'slug-mismatch' }
    let snapshot = snapshots.get(operation.operationId)
    if (retry && fields.every(key => form.getAll(key).length === 1 && typeof form.get(key) === 'string')) snapshot = Object.fromEntries(fields.map(key => [key, form.get(key)])) as Snapshot
    if (!snapshot) return { state: 'unavailable' }
    if (retry && snapshot.slug !== operation.slug) return { state: 'slug-mismatch' }
    const body = new FormData()
    for (const key of fields) body.set(key, snapshot[key])
    body.set('operationId', operation.operationId)
    const encoded = new Request(new URL(createEndpoint, origin), { method: 'POST', body })
    const type = encoded.headers.get('content-type')
    if (!type) return { state: 'prepare-failed' }
    const bytes = await encoded.arrayBuffer()
    const issued = await send(createEndpoint, { method: 'POST', headers: { 'content-type': type, 'x-djs-nonce-issue': '1' }, body: bytes, signal: AbortSignal.timeout(10000) })
    const issue: unknown = await issued.json()
    if (!issued.ok || !issue || typeof issue !== 'object' || !('nonce' in issue) || typeof issue.nonce !== 'string') return { state: 'uncertain', slug: pending }
    if (storage.getItem(pendingKey) !== pending) return { state: 'blocked', slug: storage.getItem(pendingKey) ?? pending }
    dispatched = true
    const response = await send(createEndpoint, { method: 'POST', headers: { 'content-type': type, 'x-djs-nonce': issue.nonce }, body: bytes, signal: AbortSignal.timeout(10000) })
    const result: unknown = await response.json()
    if (response.status === 409) return { state: 'conflict' }
    if (response.status === 201 && result && typeof result === 'object' && 'productId' in result && Number.isSafeInteger(result.productId) && (result.productId as number) > 0 && 'stableId' in result && typeof result.stableId === 'string' && /^DEMO-CMS-[0-9a-f-]{36}$/.test(result.stableId)) {
      if (storage.getItem(pendingKey) === pending) storage.removeItem(pendingKey)
      snapshots.delete(operation.operationId)
      return { state: 'created', product: { productId: result.productId as number, stableId: result.stableId } }
    }
    return { state: 'uncertain', slug: pending }
  } catch { return pending || dispatched ? { state: 'uncertain', slug: pending } : { state: 'unavailable' } }
}

export function releasePending(storage: StorageAccess, pending: string, acknowledged: boolean): boolean {
  if (!acknowledged || !pending) return false
  try {
    if (storage.getItem(pendingKey) === pending) {
      storage.removeItem(pendingKey)
      const operation = parsePending(pending)
      if (operation) snapshots.delete(operation.operationId)
    } else if (storage.getItem(legacyPendingKey) === pending) storage.removeItem(legacyPendingKey)
    else return false
    return true
  } catch { return false }
}
