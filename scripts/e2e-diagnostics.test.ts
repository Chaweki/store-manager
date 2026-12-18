import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { checkDiagnosticsFolder, exportDiagnostics, listeningInodes, parseStat, sanitizeDiagnostics, sensitiveFindings, type DiagnosticsContext } from './e2e-diagnostics'

// The run's secrets have these forms (scripts/run-v3-e2e.ts): generated here too, never written in the source.
const SECRET = randomBytes(16).toString('hex')
const OWNER = randomBytes(15).toString('base64url')
// A Windows user's folder, built from parts (the repository's confidentiality check refuses such paths written out).
const WINDOWS_HOME = ['C:', 'Users', 'someone'].join('\\')
const context: DiagnosticsContext = {
  secrets: [SECRET, OWNER],
  folders: [
    { path: '/home/runner/work/store-manager/store-manager', label: '<checkout>' },
    { path: '/tmp', label: '<tmp>' },
    { path: '/home/runner', label: '<home>' },
  ],
}

describe('sanitizeDiagnostics', () => {
  it('replaces every secret of the run, also percent-encoded, and leaves nothing to find', () => {
    const text = `password ${SECRET} and owner ${OWNER} and ${encodeURIComponent(`${SECRET}/`)}`
    const out = sanitizeDiagnostics(text, context)
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain(OWNER)
    expect(sensitiveFindings(out, context)).toEqual([])
  })

  it('replaces the password of a connection string, not the rest of it', () => {
    const out = sanitizeDiagnostics('connect postgresql://djs_v3_manager:s3cr%2Ft-pass@127.0.0.1:54680/djs_v3_e2e failed', context)
    expect(out).toBe('connect postgresql://djs_v3_manager:<redacted>@127.0.0.1:54680/djs_v3_e2e failed')
    expect(sensitiveFindings(out, context)).toEqual([])
  })

  it('replaces the value of a credential assignment', () => {
    const out = sanitizeDiagnostics('DJS_PAYLOAD_SECRET=abcdef0123456789 POSTGRES_PASSWORD: "hunter2hunter2" DJS_TEST_DATABASE_MARKER=ABCD', context) // gitleaks:allow (synthetic samples the sanitizer must replace)
    expect(out).toBe('DJS_PAYLOAD_SECRET=<redacted> POSTGRES_PASSWORD: "<redacted>" DJS_TEST_DATABASE_MARKER=<redacted>')
    expect(sensitiveFindings(out, context)).toEqual([])
  })

  it('replaces the checkout before the home folder that contains it', () => {
    const out = sanitizeDiagnostics('at /home/runner/work/store-manager/store-manager/src/a.ts and /home/runner/.npm/_logs and /tmp/djs-v3-e2e-x', context)
    expect(out).toBe('at <checkout>/src/a.ts and <home>/.npm/_logs and <tmp>/djs-v3-e2e-x')
    expect(sensitiveFindings(out, context)).toEqual([])
  })

  it('replaces a Windows folder in every spelling', () => {
    const checkout = `${WINDOWS_HOME}\\checkout`
    const windows: DiagnosticsContext = { secrets: [], folders: [{ path: `${checkout}\\`, label: '<checkout>' }] }
    const text = `${checkout}\\src and ${checkout.replace(/\\/g, '/')}/e2e and "${checkout.replace(/\\/g, '\\\\')}\\\\x"`
    const out = sanitizeDiagnostics(text, windows)
    expect(out).toBe('<checkout>\\src and <checkout>/e2e and "<checkout>\\\\x"')
    expect(sensitiveFindings(out, windows)).toEqual([])
  })
})

describe('sensitiveFindings', () => {
  it('names what it finds without the value', () => {
    const findings = sensitiveFindings(`${SECRET} postgres://u:p4ss@h/d -----BEGIN RSA PRIVATE KEY----- ${WINDOWS_HOME}\\x /home/other/y`, context) // gitleaks:allow (synthetic samples the checks must find)
    expect(findings).toEqual(['a secret of the run', 'a connection string with a password', 'a private key', 'a long hexadecimal string', "a user's folder"])
    expect(findings.join(' ')).not.toContain(SECRET)
  })

  it('finds a credential assignment and a folder of the run', () => {
    expect(sensitiveFindings('API_TOKEN=abc123 in /home/runner/work/store-manager/store-manager', context)).toEqual(['a credential assignment', 'a local folder of this run', "a user's folder"])
  })

  it('finds access tokens and long hexadecimal strings, but not Playwright test ids', () => {
    expect(sensitiveFindings('cookie payload-token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig', context)).toEqual(['an access token']) // gitleaks:allow (a synthetic token shape)
    expect(sensitiveFindings('token ghp_0123456789abcdefghijABCDEFGHIJ', context)).toEqual(['an access token'])
    expect(sensitiveFindings('marker 0123456789ABCDEF0123456789ABCDEF', context)).toEqual(['a long hexadecimal string'])
    expect(sensitiveFindings('"id": "3f0a1d2b8c7e1f2a3b4c-5d6e7f8a9b0c1d2e3f4a"', context)).toEqual([])
  })

  it("finds a user's folder in a file:// URL and root's home", () => {
    expect(sensitiveFindings('at file:///home/other/app/x.js:1:2', context)).toEqual(["a user's folder"])
    expect(sensitiveFindings('see /root/.npm/_logs/debug.log', context)).toEqual(["a user's folder"])
    expect(sensitiveFindings('mounted on /rootfs and /homepage', context)).toEqual([])
  })

  it('accepts an ordinary lane log', () => {
    expect(sensitiveFindings('test:e2e: startup refusal probe: not ready: login page 500, sign-in probe 500\nManager start-up refused: the V3 database is not ready', context)).toEqual([])
  })
})

describe('exportDiagnostics', () => {
  let work = ''
  afterEach(() => { if (work) rmSync(work, { recursive: true, force: true }) })

  it('exports sanitized text, withholds what still fails a check and every binary file, and lists both', () => {
    work = mkdtempSync(path.join(os.tmpdir(), 'e2e-diagnostics-test-'))
    const logs = path.join(work, 'logs')
    const out = path.join(work, 'out')
    rmSync(logs, { recursive: true, force: true })
    writeFileSync(path.join(work, 'clean.log'), `uri postgresql://u:${SECRET}@127.0.0.1/d in /tmp/x\n`)
    // A private key cannot be sanitized: the whole file is withheld.
    writeFileSync(path.join(work, 'key.log'), '-----BEGIN PRIVATE KEY-----\nMIIE\n')
    writeFileSync(path.join(work, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))
    const result = exportDiagnostics([
      { name: 'clean.log', file: path.join(work, 'clean.log') },
      { name: 'key.log', file: path.join(work, 'key.log') },
      { name: 'shot.png', file: path.join(work, 'shot.png') },
      { name: 'missing.log', file: path.join(work, 'missing.log') },
    ], out, context)
    expect(result.exported).toEqual(['clean.log'])
    expect(result.withheld).toEqual([{ name: 'key.log', reasons: ['a private key'] }, { name: 'shot.png', reasons: ['binary file'] }])
    expect(readdirSync(out).sort()).toEqual(['MANIFEST.txt', 'clean.log'])
    expect(readFileSync(path.join(out, 'clean.log'), 'utf8')).toBe('uri postgresql://u:<redacted>@127.0.0.1/d in <tmp>/x\n')
    const manifest = readFileSync(path.join(out, 'MANIFEST.txt'), 'utf8')
    expect(manifest).toContain('withheld  key.log: a private key')
    expect(manifest).not.toContain(SECRET)
  })
})

describe('checkDiagnosticsFolder', () => {
  let work = ''
  afterEach(() => { if (work) rmSync(work, { recursive: true, force: true }) })

  it('accepts sanitized text files and refuses every other kind, with the reasons only', () => {
    work = mkdtempSync(path.join(os.tmpdir(), 'e2e-diagnostics-check-'))
    const run = path.join(work, 'v3eabc')
    mkdirSync(run)
    writeFileSync(path.join(run, 'MANIFEST.txt'), 'exported  manager.log\n')
    writeFileSync(path.join(run, 'manager.log'), 'Manager start-up refused: the V3 database is not ready\nat <checkout>/src/a.ts\n')
    writeFileSync(path.join(run, 'leak.log'), `at ${path.join(work, 'v3eabc', 'x')}\n`)
    writeFileSync(path.join(run, 'trace.zip'), 'PK')
    writeFileSync(path.join(run, 'shot.png.txt'), Buffer.from([0x89, 0x00]))
    const report = checkDiagnosticsFolder(work, { secrets: [], folders: [{ path: work, label: '<tmp>' }] })
    const byFile = Object.fromEntries(report.map((entry) => [entry.file, entry.findings]))
    // The temporary folder is also a user's folder where it lies under one (Windows, macOS): both checks may name it.
    expect(byFile['v3eabc/leak.log']).toContain('a local folder of this run')
    delete byFile['v3eabc/leak.log']
    expect(byFile).toEqual({
      'v3eabc/MANIFEST.txt': [],
      'v3eabc/manager.log': [],
      'v3eabc/trace.zip': ['an unexpected kind of file'],
      'v3eabc/shot.png.txt': ['a binary file'],
    })
  })
})

describe('/proc parsers', () => {
  it('reads a stat line whose name holds spaces and parentheses', () => {
    expect(parseStat('4242 (next-server (v16.4.5)) S 4200 4100 4100 0 -1 4194560 0')).toEqual({ pid: 4242, name: 'next-server (v16.4.5)', state: 'S', ppid: 4200, pgid: 4100 })
    expect(parseStat('garbage')).toBeNull()
  })

  it('finds the LISTEN sockets on the given ports only', () => {
    const tcp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:0D7A 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 55501 1 0',
      '   1: 0100007F:0D7B 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 55502 1 0',
      '   2: 0100007F:0D7A 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1001        0 55503 1 0',
    ].join('\n')
    expect([...listeningInodes(tcp, [3450])]).toEqual([['55501', 3450]])
  })
})
