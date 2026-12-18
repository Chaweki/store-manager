// The contract of the usage read of « Taux de change », a performance measure (make the read faster first):
// how many approvals not yet active each active rate source's deactivation would make stale, for every source of the page
// in ONE request (src/cms/pricing-impact.ts, loadDeactivationUsage). Before, each source card sent its own impact read,
// and those reads queued one behind the other.
//
//   GET /manager/api/pricing/impact/usage?profile=<id>&profile=<id>…   →   200 { status: 'ok', usage: [{ profileId, total }] }
//
// The query is read strictly: only `profile`, 1 to USAGE_MAX_SOURCES distinct ids, nothing else (400 `invalid`). The
// answer lists the asked sources in the asked order. Same role and the same refusals as the impact route.

/** The route, beside the impact route it shares its readers with. */
export const USAGE_PATH = '/manager/api/pricing/impact/usage'

/** At most this many sources in one read (« Taux de change » lists the store's rate sources). */
export const USAGE_MAX_SOURCES = 50

export interface SourceUsage {
  readonly profileId: number
  readonly total: number
}

export type UsageAnswer = { readonly status: 'ok'; readonly usage: readonly SourceUsage[] }

const MAX_INT4 = 2_147_483_647
const ID_TEXT = /^[1-9][0-9]{0,9}$/

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_INT4
}

/** The query of `profileIds`, in their order; null when they are not 1 to USAGE_MAX_SOURCES distinct ids. */
export function usageQueryOf(profileIds: readonly number[]): string | null {
  if (profileIds.length === 0 || profileIds.length > USAGE_MAX_SOURCES || !profileIds.every(isId) || new Set(profileIds).size !== profileIds.length) return null
  const params = new URLSearchParams()
  for (const id of profileIds) params.append('profile', String(id))
  return params.toString()
}

/** The strict reading of the route's query: the asked ids in their order, or null for anything else. */
export function parseUsageQuery(params: URLSearchParams): readonly number[] | null {
  const keys = [...params.keys()]
  if (keys.length === 0 || keys.length > USAGE_MAX_SOURCES || keys.some((key) => key !== 'profile')) return null
  const ids: number[] = []
  for (const text of params.getAll('profile')) {
    if (!ID_TEXT.test(text)) return null
    const id = Number(text)
    if (!isId(id) || ids.includes(id)) return null
    ids.push(id)
  }
  return ids
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** The browser's strict reading of a 200 answer to `asked`: exactly one count per asked source, in order; else null. */
export function readUsageAnswer(value: unknown, asked: readonly number[]): UsageAnswer | null {
  if (!isPlainObject(value) || value.status !== 'ok' || !Array.isArray(value.usage) || value.usage.length !== asked.length) return null
  const usage: SourceUsage[] = []
  for (const [index, each] of value.usage.entries()) {
    if (!isPlainObject(each)) return null
    const { profileId, total } = each
    if (profileId !== asked[index] || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return null
    usage.push({ profileId, total })
  }
  return { status: 'ok', usage }
}
