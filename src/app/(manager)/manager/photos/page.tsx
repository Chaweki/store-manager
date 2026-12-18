import { redirect } from 'next/navigation'

import { ownerSession } from '@/cms/session'
import { ManagerShell } from '@/components/manager/ManagerShell'
import { PhotoLibrary } from '@/components/manager/PhotoLibrary'
import { loadManagerMediaNative, type LibraryPhoto } from '@/lib/manager-media'

export const dynamic = 'force-dynamic'

export default async function PhotosPage() {
  const session = await ownerSession()
  if (!session) redirect('/manager/login')
  let photos: LibraryPhoto[] | null = null
  try {
    photos = await loadManagerMediaNative(session)
  } catch {
    console.error('Manager media library load failed')
  }
  return <ManagerShell listPage section="photos" breadcrumbs={[{ label: 'Catalogue' }, { label: 'Photothèque' }]}><PhotoLibrary initialPhotos={photos} /></ManagerShell>
}
