import { existsSync } from 'node:fs'
import path from 'node:path'

// The sign-in photo is optional: a local image at public/demo-media/etoile-studio.jpg (Git-ignored). This repository
// ships no photography, so a build normally has no such file and must not ask for one (the page would show an empty
// frame and a 404). Without the file, the frame stays as a plain panel, with no image and no caption naming one.

export const LOGIN_PHOTO = { src: '/demo-media/etoile-studio.jpg', width: 1408, height: 768 } as const

/** The photo when its file is in `public/` under `root` (the app's working folder), else null. */
export function loginPhotoOf(root: string = process.cwd()): typeof LOGIN_PHOTO | null {
  return existsSync(path.join(root, 'public', ...LOGIN_PHOTO.src.split('/').filter(Boolean))) ? LOGIN_PHOTO : null
}
