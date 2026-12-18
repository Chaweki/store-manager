// The V2 operator scripts refuse a V3 configuration before any connection, and still try their database with a V2 one.
// Each script is started for real (node --import tsx), its database address pointing at a local listener that only
// counts the connections it receives (no PostgreSQL is involved).
import { spawn } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { v2OperatorRefusal } from './v2-operator-guard'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPTS = ['scripts/bootstrap-owner.ts', 'scripts/migrate.ts', 'scripts/seed.ts'] as const

let server: Server
let port = 0
let connections = 0
const sockets = new Set<Socket>()
beforeAll(async () => {
  server = createServer((socket) => { connections += 1; sockets.add(socket); socket.on('error', () => undefined); socket.destroy() })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})
afterAll(async () => { for (const s of sockets) s.destroy(); await new Promise<void>((resolve) => server.close(() => resolve())) })

/** The operating system's variables only: never a DJS_, PG* or database setting of the test process. */
const baseEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DJS_|PG|DATABASE_URL$|POSTGRES_|SUPABASE_|NODE_OPTIONS$)/.test(k)))
function run(script: string, env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: ROOT, env: { ...baseEnv(), ...env } as NodeJS.ProcessEnv, windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
    child.stdout.on('data', () => undefined)
    const timer = setTimeout(() => child.kill(), 60_000)
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stderr }) })
  })
}
const owner = { DJS_OWNER_EMAIL: 'owner@guard-test.invalid', DJS_OWNER_PASSWORD: 'Guard-test-password-1234' }

describe('the V2 operator scripts and the V3 authority', () => {
  it('names every V3 configuration and only those', () => {
    expect(v2OperatorRefusal({ DJS_DATABASE_AUTHORITY: 'v3' })).toBe('DJS_DATABASE_AUTHORITY is set')
    expect(v2OperatorRefusal({ DJS_DATABASE_AUTHORITY: 'anything' })).toBe('DJS_DATABASE_AUTHORITY is set')
    expect(v2OperatorRefusal({ DJS_DATABASE_PROVIDER: 'supabase' })).toBe('DJS_DATABASE_PROVIDER is set')
    expect(v2OperatorRefusal({ DJS_DATABASE_URI: 'postgresql://djs_v3_manager:x@127.0.0.1:5432/djs_local' })).toBe('DJS_DATABASE_URI names a V3 login or database')
    expect(v2OperatorRefusal({ DJS_DATABASE_URI: 'postgresql://djs_v3_manager.abcdefghijklmnopqrst:x@db.example.invalid:6543/postgres' })).toBe('DJS_DATABASE_URI names a V3 login or database')
    expect(v2OperatorRefusal({ DJS_DATABASE_URI: 'postgresql://djs_local:x@127.0.0.1:5432/djs_v3_dev' })).toBe('DJS_DATABASE_URI names a V3 login or database')
    expect(v2OperatorRefusal({ DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: 'postgresql://postgres:x@127.0.0.1:5432/djs_test' })).toBeNull()
    expect(v2OperatorRefusal({ DJS_DATABASE_MODE: 'local', DJS_DATABASE_URI: 'postgresql://djs_local:x@127.0.0.1:5432/djs_local' })).toBeNull()
    expect(v2OperatorRefusal({})).toBeNull()
  })

  for (const script of SCRIPTS) {
    it(`${script}: a V3 configuration is refused before any connection (exit 2); a V2 one still reaches its database`, async () => {
      const before = connections
      const refused = await run(script, { ...owner, DJS_RUNTIME_IDENTITY: 'manager', DJS_DATABASE_AUTHORITY: 'v3', DJS_DATABASE_MODE: 'local', DJS_DATABASE_URI: `postgresql://djs_v3_manager:synthetic@127.0.0.1:${port}/djs_v3_dev` })
      expect(refused.code, refused.stderr).toBe(2)
      expect(refused.stderr).toContain(`${script} is a V2 operator script and refuses the V3 authority (DJS_DATABASE_AUTHORITY is set): nothing was connected or changed`)
      expect(refused.stderr).not.toContain('synthetic')
      expect(connections, 'no connection reached the database address').toBe(before)
      // The legitimate V2 path is unchanged: with a V2 test configuration the script goes on and opens its connection
      // (the listener closes it at once, so the script then fails: that failure is not under test).
      const v2 = await run(script, { ...owner, DJS_DATABASE_MODE: 'test', DJS_DATABASE_URI: `postgresql://postgres:synthetic@127.0.0.1:${port}/djs_test`, DJS_TEST_DATABASE_MARKER: 'A'.repeat(32) })
      expect(v2.code, v2.stderr).not.toBe(2)
      expect(connections - before, `${script} reached its database with the V2 configuration`).toBeGreaterThan(0)
    }, 120_000)
  }
})
