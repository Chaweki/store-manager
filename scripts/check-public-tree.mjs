// `npm run check:public`: the confidentiality check every commit must pass. It reads every file Git would publish
// (tracked, plus untracked files that .gitignore does not exclude) and reports, by file and line, what must never be
// published:
// - blocking: hosting identifiers (managed-database hosts, deployment hosts, project, team and deployment ids); personal
//   contact details (an e-mail address outside the reserved example domains, a user-profile path); governance traces of
//   a private project (quoted or dated decisions and authorizations, pull-request references, internal ticket and
//   decision document paths); and every rule of an optional private denylist kept outside the repository;
// - advisory (counted, not blocking): decision wording and dated comments, and the private denylist's advisory rules.
// Matches are printed masked (their first characters only). Exit status: 0 clean, 1 a blocking finding, 2 refused.
// Secrets are gitleaks' job (see README), not this script's.
//
// The private denylist (STORE_MANAGER_DENYLIST=<absolute path outside the repository>) holds what must not be named in
// the repository itself, not even in this script. One rule per line:
//   <text>                           an exact string, case-insensitive, blocking (at least 4 characters);
//   blocking <id> /<regex>/<flags>   a blocking pattern;
//   advisory <id> /<regex>/<flags>   an advisory pattern, counted only;
//   # …                              a comment.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.env.CHECK_PUBLIC_ROOT ? path.resolve(process.env.CHECK_PUBLIC_ROOT) : fileURLToPath(new URL('../', import.meta.url))
const SELF = 'scripts/check-public-tree.mjs'

// Reserved and placeholder domains (RFC 2606/6761, and the French interface's « exemple » placeholder).
const RESERVED_EMAIL = /@(?:[a-z0-9-]+\.)*(?:invalid|example|test|localhost)$|@(?:[a-z0-9-]+\.)*-?ex[ae]mple\.(?:com|org|net|fr)$|@users\.noreply\.github\.com$/i
// Third-party licence notices keep their authors' contact lines verbatim.
const LICENCE_NOTICE = /(?:^|\/)(?:LICEN[CS]E|NOTICE|THIRD_PARTY_NOTICES)[^/]*$|-OFL\.txt$/
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)'
const DECISION = '(?:decision|authori[sz]ation|directive|direction|approval|adjustment|review)s?'

const BLOCKING = [
  { id: 'hosting-host', pattern: /\b[a-z0-9]{20}\.(?:supabase\.co|pooler\.supabase\.com|storage\.supabase\.co)\b/i },
  { id: 'hosting-host', pattern: /\b[a-z0-9-]+\.vercel\.app\b/i },
  { id: 'hosting-id', pattern: /\b(?:prj|team|dpl)_[A-Za-z0-9]{12,}\b/ },
  { id: 'personal-path', pattern: /\b[A-Za-z]:[\\/]+Users[\\/]+(?!Public\b)[A-Za-z0-9._-]+/ },
  { id: 'personal-path', pattern: /(?<![\w.])\/Users\/(?!Shared\b)[A-Za-z0-9._-]+\// },
  // A quoted or dated decision of a project's owner. "owner decision" alone is also product wording (a readiness level
  // the store owner resolves), so it blocks only with a date, a quotation, a pull-request number or a decision id.
  { id: 'governance-quote', pattern: new RegExp(`\\bowner(?:'s|’s)?\\s+${DECISION}\\b(?=.*(?:«|\\b\\d{1,2} ${MONTH}\\b|#\\d|\\b[A-Z]{1,4}-\\d))`, 'i') },
  { id: 'governance-quote', pattern: /\bowner(?:'s|’s)?\s+(?:decision|authori[sz]ation)s?(?:,\s*\d{1,2}\b|\s+of\b)/i },
  { id: 'governance-quote', pattern: /\(owner,\s+\d{1,2}\s+[A-Z][a-z]+\s+20\d\d\b/ },
  { id: 'governance-quote', pattern: /«\s*[A-Z]{2,6}\s+—|"[A-Z]{2,6}\s+—\s/ },
  { id: 'governance-pr', pattern: /\b(?:PR|pull request)\s*#\d+|\bof\s+#\d{2,4}\b|\(#\d{2,4}\)/i },
  { id: 'governance-path', pattern: /\bdocs\/(?:tickets|decisions|governance|sprint-\d+)\b|\b[A-Z_]*(?:GOVERNANCE|ROADMAP|TRACEABILITY)[A-Z_]*(?:\.md)?\b/ },
]
const ADVISORY = [
  { id: 'owner-wording', pattern: new RegExp(`\\bowner(?:'s|’s)?\\s+${DECISION}\\b`, 'i') },
  { id: 'dated-comment', pattern: new RegExp(`\\b\\d{1,2} ${MONTH} 20\\d\\d\\b`) },
]
// An address with an alphabetic top-level domain; the user-information part of a URI (`scheme://user:password@host`) is not one.
const EMAIL = /(?<![:/A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g

function refuse(message) {
  console.error(`check:public: REFUSED: ${message}`)
  process.exit(2)
}

function publishedFiles() {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
  return out.split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/'))
}

/** The private denylist's exact strings and patterns; none without STORE_MANAGER_DENYLIST. */
function denylist() {
  const file = process.env.STORE_MANAGER_DENYLIST
  if (!file) return { strings: [], blocking: [], advisory: [] }
  if (!path.isAbsolute(file)) refuse('STORE_MANAGER_DENYLIST must be an absolute path')
  const relative = path.relative(root, file)
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) refuse('the denylist must live outside the repository')
  const rules = { strings: [], blocking: [], advisory: [] }
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const rule = /^(blocking|advisory)\s+([a-z0-9-]+)\s+\/(.+)\/([a-z]*)$/.exec(line)
    if (rule) {
      let pattern
      try { pattern = new RegExp(rule[3], rule[4].replace(/g/g, '')) } catch { refuse(`denylist line ${index + 1}: invalid pattern`) }
      rules[rule[1]].push({ id: rule[2], pattern })
    } else if (/^(?:blocking|advisory)\s/.test(line)) refuse(`denylist line ${index + 1}: a rule must read "<blocking|advisory> <id> /<regex>/<flags>"`)
    else if (line.length >= 4) rules.strings.push(line.toLowerCase())
  })
  return rules
}

const mask = (text) => `${text.slice(0, 4)}…(${text.length})`
const blocking = []
const advisory = new Map()
const deny = denylist()
const advisoryRules = [...ADVISORY, ...deny.advisory]
let scanned = 0
for (const file of publishedFiles()) {
  let buffer
  try { buffer = readFileSync(path.join(root, file)) } catch { continue }
  if (buffer.includes(0)) continue // binary
  scanned++
  const lines = buffer.toString('utf8').split(/\r?\n/)
  lines.forEach((line, index) => {
    const where = `${file}:${index + 1}`
    const lower = line.toLowerCase()
    for (const entry of deny.strings) if (lower.includes(entry)) blocking.push({ id: 'denylist', where, match: mask(entry) })
    for (const rule of deny.blocking) {
      const m = rule.pattern.exec(line)
      if (m) blocking.push({ id: rule.id, where, match: mask(m[0]) })
    }
    if (file === SELF) return
    const seen = new Set()
    for (const rule of BLOCKING) {
      const m = rule.pattern.exec(line)
      if (m && !seen.has(rule.id)) { seen.add(rule.id); blocking.push({ id: rule.id, where, match: mask(m[0]) }) }
    }
    if (!LICENCE_NOTICE.test(file)) for (const m of line.matchAll(EMAIL)) if (!RESERVED_EMAIL.test(m[0])) blocking.push({ id: 'personal-email', where, match: mask(m[0]) })
    for (const rule of advisoryRules) {
      const found = line.match(new RegExp(rule.pattern.source, `${rule.pattern.flags}g`))
      if (found) advisory.set(rule.id, (advisory.get(rule.id) ?? 0) + found.length)
    }
  })
}

const byId = new Map()
for (const f of blocking) byId.set(f.id, [...(byId.get(f.id) ?? []), f])
const patterns = deny.blocking.length + deny.advisory.length
console.log(`check:public: ${scanned} text files scanned${deny.strings.length + patterns ? `, private denylist: ${deny.strings.length} strings, ${patterns} patterns` : ', no private denylist'}`)
for (const [id, findings] of byId) {
  const files = new Set(findings.map((f) => f.where.replace(/:\d+$/, '')))
  console.log(`  BLOCK ${id}: ${findings.length} line(s) in ${files.size} file(s)`)
  for (const f of findings.slice(0, Number(process.env.CHECK_PUBLIC_SHOW ?? 5))) console.log(`        ${f.where}  ${f.match}`)
}
for (const [id, count] of advisory) console.log(`  advisory ${id}: ${count} occurrence(s)`)
console.log(`check:public: ${blocking.length ? `FAILED (${blocking.length} blocking line(s))` : 'PASS (no blocking finding)'}`)
process.exit(blocking.length ? 1 : 0)
