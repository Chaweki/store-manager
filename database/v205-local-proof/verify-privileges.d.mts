export const REVIEWED_DEFINER_SERVER_MAJOR: 16
export const reviewedDefiners: Readonly<Record<string, string>>
export type DefinerRow = { name?: unknown; trigger?: unknown; config?: unknown; table_owner?: unknown; owner_only?: unknown; sha256?: unknown }
export function definerProblems(rows: readonly DefinerRow[], serverMajor: number): string[]
export function verifyPrivileges(db: { query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }> }): Promise<void>
