// `loadManagerMediaNative` reads the native library on the request's clock.
import { afterEach, expect, it, vi } from 'vitest'

import type { NativeReadSession } from '@/cms/native-reads'

const mocks = vi.hoisted(() => ({ library: vi.fn() }))
vi.mock('@/cms/native-reads', () => ({ readMediaLibrary: mocks.library }))

import { loadManagerMediaNative } from './manager-media'

afterEach(() => { vi.useRealTimers() })

it('reads the native library once, on the current time, and returns it unchanged', async () => {
  const now = new Date('2026-11-15T12:00:00.000Z')
  vi.useFakeTimers({ toFake: ['Date'], now })
  const session = { db: {}, user: {} } as unknown as NativeReadSession
  const photos = [{ id: 9, filename: 'p9.jpg', createdAt: '2026-11-15T07:00:00.000Z', width: 800, height: 600, owner: null, state: 'recent', references: [], productNames: {} }]
  mocks.library.mockResolvedValue(photos)
  expect(await loadManagerMediaNative(session)).toBe(photos)
  expect(mocks.library).toHaveBeenCalledTimes(1)
  expect(mocks.library).toHaveBeenCalledWith(session, now)
  mocks.library.mockRejectedValue(new Error('unavailable'))
  await expect(loadManagerMediaNative(session)).rejects.toThrow('unavailable')
})
