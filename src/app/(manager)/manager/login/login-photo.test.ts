import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LOGIN_PHOTO, loginPhotoOf } from './login-photo'

// The sign-in page asks for its demonstration photo only when the file was derived into public/.
describe('sign-in photo', () => {
  const roots: string[] = []
  const root = () => { const dir = mkdtempSync(path.join(tmpdir(), 'djs-login-photo-')); roots.push(dir); return dir }
  afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })

  it('is shown when public/demo-media holds it', () => {
    const dir = root()
    mkdirSync(path.join(dir, 'public', 'demo-media'), { recursive: true })
    writeFileSync(path.join(dir, 'public', 'demo-media', 'etoile-studio.jpg'), 'fictional bytes')
    expect(loginPhotoOf(dir)).toEqual(LOGIN_PHOTO)
  })

  it('is left out, never requested, when the build has no demonstration media (the hosted demonstration)', () => {
    expect(loginPhotoOf(root())).toBeNull()
  })
})
