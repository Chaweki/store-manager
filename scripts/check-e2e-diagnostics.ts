// CI, after a failed browser lane: checks artifacts/v3-e2e-diagnostics/ again before it is uploaded
// (.github/workflows/ci.yml). Every file must be a regular text file of an expected kind, within the export limit, and
// pass every check of scripts/e2e-diagnostics.ts against this runner's folders. The run's own secrets ended with the
// runner, which checked every file against them before writing it. Prints each file's name, size and the names of
// the checks it failed, never a value. Exits 1 when any check fails; CI then uploads nothing, and the job log keeps
// the runner's sanitized output.
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { checkDiagnosticsFolder } from './e2e-diagnostics'

const tool = 'check:e2e-diagnostics'
const folder = path.resolve(process.argv[2] ?? 'artifacts/v3-e2e-diagnostics')
const shown = path.relative(process.cwd(), folder).split(path.sep).join('/')
if (!existsSync(folder)) {
  console.log(`${tool}: ${shown} does not exist; nothing to upload`)
  process.exit(0)
}
const folders = [
  { path: process.cwd(), label: '<checkout>' },
  ...(process.env.RUNNER_TEMP ? [{ path: process.env.RUNNER_TEMP, label: '<runner temp>' }] : []),
  { path: os.tmpdir(), label: '<tmp>' },
  { path: os.homedir(), label: '<home>' },
]
const report = checkDiagnosticsFolder(folder, { secrets: [], folders })
for (const entry of report) console.log(`${tool}: ${shown}/${entry.file} (${entry.bytes} bytes): ${entry.findings.length ? `REFUSED: ${entry.findings.join(', ')}` : 'clean'}`)
const refused = report.filter((entry) => entry.findings.length).length
console.log(`${tool}: ${report.length} file(s), ${refused} refused; ${refused || !report.length ? 'nothing will be uploaded' : 'safe to upload'}`)
process.exit(refused || !report.length ? 1 : 0)
