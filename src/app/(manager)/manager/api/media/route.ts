import { checkedOwnerSession, jsonError } from '@/cms/manager-route'
import { managerLogger } from '@/cms/manager-logger'
import { loadManagerMediaNative } from '@/lib/manager-media'

export async function GET() {
  const session = await checkedOwnerSession()
  if (session instanceof Response) return session
  if (!session) return jsonError('Sign in as the owner', 401)
  try {
    const photos = await loadManagerMediaNative(session)
    return Response.json({ photos }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    managerLogger().error('Manager media library load failed')
    return jsonError('The photo library is temporarily unavailable', 500)
  }
}
