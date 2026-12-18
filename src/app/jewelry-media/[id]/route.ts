import type { NextRequest } from 'next/server'

import { deliverJewelryMedia, privateMediaFailure } from '@/cms/native-media-delivery'

// Owner preview (`?preview=1`) and public delivery of jewelry photos, on the
// native media-delivery modules (src/cms/native-media-delivery.ts).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    return await deliverJewelryMedia(id, request.nextUrl.searchParams)
  } catch {
    // Do not forward the exception to Next or include untrusted error fields.
    return privateMediaFailure()
  }
}
