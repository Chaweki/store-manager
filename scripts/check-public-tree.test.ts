import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// The confidentiality scanner against planted samples: each rule must catch its sample in a throw-away Git work tree,
// a clean tree must pass, and a misplaced or malformed private denylist must be refused. The samples are assembled at
// run time, so that this file does not itself match the scanner (or gitleaks).
const SCRIPT = fileURLToPath(new URL('./check-public-tree.mjs', import.meta.url))
const j = (...parts: string[]) => parts.join('')

let base: string
let repo: string

function write(relative: string, text: string | Buffer) {
  const file = path.join(repo, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function scan(denylist?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, CHECK_PUBLIC_ROOT: repo, CHECK_PUBLIC_SHOW: '50' }
  delete env.STORE_MANAGER_DENYLIST
  if (denylist !== undefined) env.STORE_MANAGER_DENYLIST = denylist
  const run = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' })
  return { status: run.status, out: `${run.stdout}${run.stderr}` }
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'check-public-'))
  repo = path.join(base, 'repo')
  mkdirSync(repo)
  const init = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' })
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`)
  write('README.md', '# A clean project\n\nContact: someone@example.com, or a placeholder such as name@exemple.fr.\n')
})

afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('the confidentiality scanner', () => {
  it('passes a clean tree and says so', () => {
    expect(scan()).toEqual({ status: 0, out: expect.stringContaining('PASS (no blocking finding)') })
  })

  it.each([
    ['hosting-host', j('postgres://u@', 'a'.repeat(20), '.supa', 'base.co:5432/db')],
    ['hosting-host', j('https://shop-preview.ver', 'cel.app/')],
    ['hosting-id', j('project: prj', '_A1b2C3d4E5f6G7h8')],
    ['personal-path', j('C:', '\\Users\\', 'someone\\notes.txt')],
    ['personal-path', j('/Users/', 'someone/notes.txt')],
    ['personal-email', j('write to someone', '@', 'mail.org')],
    ['governance-quote', j('// the owner', ' decision of 3 March 2025')],
    ['governance-quote', j('// (owner', ', 3 March 2025: keep it)')],
    ['governance-quote', j('// « ABC', ' — Final plan »')],
    ['governance-pr', j('// fixed in P', 'R #12')],
    ['governance-path', j('// see docs/', 'tickets/X-1.md')],
  ])('blocks a planted %s sample', (id, sample) => {
    write('src/planted.ts', `export const x = 1\n${sample}\n`)
    const { status, out } = scan()
    expect(status).toBe(1)
    expect(out).toContain(`BLOCK ${id}: 1 line(s) in 1 file(s)`)
    expect(out).toContain('src/planted.ts:2')
    // Masked: never the whole match.
    expect(out).not.toContain(sample.trim())
  })

  it('keeps the reserved example domains and licence notices, and skips binary files', () => {
    write('LICENSE', j('Copyright the authors <someone', '@', 'mail.org>\n'))
    write('fonts/Example-OFL.txt', j('Reserved Font Name, contact someone', '@', 'mail.org\n'))
    write('image.bin', Buffer.from([0, 1, 2, ...Buffer.from(j('someone', '@', 'mail.org'))]))
    expect(scan().status).toBe(0)
  })

  it('counts decision wording and dated comments without blocking on them', () => {
    write('src/a.ts', j('// the owner', ' review step\n// written on 4 May 2024\n'))
    const { status, out } = scan()
    expect(status).toBe(0)
    expect(out).toContain('advisory owner-wording: 1 occurrence(s)')
    expect(out).toContain('advisory dated-comment: 1 occurrence(s)')
  })

  it('applies the private denylist: exact strings and blocking patterns block, advisory patterns count', () => {
    const denylist = path.join(base, 'denylist.txt')
    writeFileSync(denylist, ['# private', 'acme-secret-name', 'blocking old-prefix /\\bzz-demo-\\d+/i', 'advisory code /\\bQX-\\d+\\b/', ''].join('\n'))
    write('src/a.ts', 'export const brand = "ACME-Secret-Name"\nexport const ref = "ZZ-DEMO-7"\n// see QX-1 and QX-2\n')
    const { status, out } = scan(denylist)
    expect(status).toBe(1)
    expect(out).toContain('private denylist: 1 strings, 2 patterns')
    expect(out).toContain('BLOCK denylist: 1 line(s) in 1 file(s)')
    expect(out).toContain('BLOCK old-prefix: 1 line(s) in 1 file(s)')
    expect(out).toContain('advisory code: 2 occurrence(s)')
    expect(out).not.toContain('acme-secret-name')
  })

  it('applies only the private denylist to the scanner itself', () => {
    const denylist = path.join(base, 'denylist.txt')
    writeFileSync(denylist, 'acme-secret-name\n')
    write('scripts/check-public-tree.mjs', j('// a sample rule: the owner', ' decision of 3 March 2025\n'))
    expect(scan(denylist).status).toBe(0)
    write('scripts/check-public-tree.mjs', '// acme-secret-name\n')
    expect(scan(denylist).status).toBe(1)
  })

  it('refuses a relative denylist path, a denylist inside the repository and a malformed rule', () => {
    expect(scan('denylist.txt')).toEqual({ status: 2, out: expect.stringContaining('must be an absolute path') })
    write('denylist.txt', 'acme-secret-name\n')
    expect(scan(path.join(repo, 'denylist.txt'))).toEqual({ status: 2, out: expect.stringContaining('must live outside the repository') })
    const bad = path.join(base, 'bad.txt')
    writeFileSync(bad, 'blocking broken-rule zz-demo\n')
    expect(scan(bad)).toEqual({ status: 2, out: expect.stringContaining('denylist line 1') })
    writeFileSync(bad, 'blocking broken-rule /([/\n')
    expect(scan(bad)).toEqual({ status: 2, out: expect.stringContaining('denylist line 1: invalid pattern') })
  })
})
