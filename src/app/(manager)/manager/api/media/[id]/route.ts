import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { loadManagerMediaNative } from '@/lib/manager-media'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  const id = Number((await params).id)
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError('Photo not found', 404)
  try {
    const photo = (await loadManagerMediaNative(session)).find((item) => item.id === id)
    return photo ? Response.json({ photo }, { headers: { 'Cache-Control': 'private, no-store' } }) : jsonError('Photo not found', 404)
  } catch {
    managerLogger().error('Manager media detail load failed')
    return jsonError('The photo library is temporarily unavailable', 500)
  }
}
