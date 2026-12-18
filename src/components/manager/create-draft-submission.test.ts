import { describe, expect, it, vi } from 'vitest'
import { legacyPendingKey, parsePending, pendingKey, releasePending, submitDraft } from './create-draft-submission'

function setup() {
  const values = new Map<string, string>()
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } }
  const form = new FormData()
  for (const [key, value] of Object.entries({ slug: 'ring', nameFr: 'Anneau', nameAr: 'خاتم', descriptionFr: 'Fiction', descriptionAr: 'خيال' })) form.set(key, value)
  return { storage, form }
}
const issue = () => Response.json({ nonce: 'fresh' })
const success = () => Response.json({ productId: 7, stableId: 'DEMO-CMS-00000000-0000-4000-8000-000000000000' }, { status: 201 })

describe('creation operation', () => {
  it('retains exact payload and key after a lost response and retries with a fresh nonce', async () => {
    const { storage, form } = setup()
    const send = vi.fn().mockResolvedValueOnce(issue()).mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(issue()).mockResolvedValueOnce(success())
    expect((await submitDraft(form, 'http://localhost', storage, send, () => {})).state).toBe('uncertain')
    const pending = storage.getItem(pendingKey)!
    expect(parsePending(pending)?.slug).toBe('ring')
    expect(pending).not.toContain('Anneau')
    expect((await submitDraft(form, 'http://localhost', storage, send, () => {})).state).toBe('blocked')
    expect((await submitDraft(new FormData(), 'http://localhost', storage, send, () => {}, true)).state).toBe('created')
    expect(storage.getItem(pendingKey)).toBeNull()
    const first = await new Request('http://localhost', send.mock.calls[1][1]).formData()
    const retry = await new Request('http://localhost', send.mock.calls[3][1]).formData()
    expect([...retry.entries()]).toEqual([...first.entries()])
  })
  it('rejects a changed slug before issuing a nonce and retains the original operation after reload', async () => {
    const { storage, form } = setup()
    const operationId = '12345678-1234-4234-8234-123456789abc'
    const pending = JSON.stringify({ operationId, slug: 'ring' })
    storage.setItem(pendingKey, pending)
    vi.resetModules()
    const fresh = await import('./create-draft-submission')
    const send = vi.fn().mockResolvedValueOnce(issue()).mockResolvedValueOnce(success())
    form.set('slug', 'different-ring')
    expect(await fresh.submitDraft(form, 'http://localhost', storage, send, () => {}, true)).toEqual({ state: 'slug-mismatch' })
    expect(send).not.toHaveBeenCalled()
    expect(storage.getItem(pendingKey)).toBe(pending)
    expect(parsePending(storage.getItem(pendingKey)!)?.operationId).toBe(operationId)
    form.set('slug', 'ring')
    expect((await fresh.submitDraft(form, 'http://localhost', storage, send, () => {}, true)).state).toBe('created')
    const retry = await new Request('http://localhost', send.mock.calls[1][1]).formData()
    expect(retry.get('operationId')).toBe(operationId)
    expect(retry.get('slug')).toBe('ring')
  })
  it('preserves legacy uncertainty and requires informed abandonment', async () => {
    const { storage, form } = setup()
    storage.setItem(legacyPendingKey, 'old-slug')
    expect((await submitDraft(form, 'http://localhost', storage, vi.fn(), () => {})).state).toBe('blocked')
    expect(releasePending(storage, 'old-slug', false)).toBe(false)
    expect(releasePending(storage, 'old-slug', true)).toBe(true)
  })
  it('after reload re-enters fields under the original key and refuses changed data without clearing pending', async () => {
    const { storage, form } = setup()
    const operationId = '12345678-1234-4234-8234-123456789abc'
    const pending = JSON.stringify({ operationId, slug: 'ring' })
    storage.setItem(pendingKey, pending)
    vi.resetModules()
    const fresh = await import('./create-draft-submission')
    const send = vi.fn().mockResolvedValueOnce(issue()).mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 })).mockResolvedValueOnce(issue()).mockResolvedValueOnce(success())
    const changed = new FormData()
    for (const [key, value] of form.entries()) changed.set(key, value)
    changed.set('nameFr', 'changed')
    expect((await fresh.submitDraft(changed, 'http://localhost', storage, send, () => {}, true)).state).toBe('conflict')
    expect(storage.getItem(pendingKey)).toBe(pending)
    expect((await fresh.submitDraft(form, 'http://localhost', storage, send, () => {}, true)).state).toBe('created')
    const first = await new Request('http://localhost', send.mock.calls[1][1]).formData()
    const retry = await new Request('http://localhost', send.mock.calls[3][1]).formData()
    expect(first.get('operationId')).toBe(operationId)
    expect(retry.get('operationId')).toBe(operationId)
    expect(retry.get('nameFr')).toBe('Anneau')
    expect(send.mock.calls[2][1].headers['x-djs-nonce-issue']).toBe('1')
  })

})
