import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const alias = { '@': path.join(dirname, 'src') }

// Two projects:
// - unit: pure and in-process tests next to the code (no database, no network);
// - integration: one suite per run, each on a new disposable PostgreSQL server that
//   scripts/test-integration.ts creates, prepares and removes. Never run it directly against a shared database.
export default defineConfig({
  test: {
    projects: [
      { resolve: { alias }, test: { name: 'unit', environment: 'node', include: ['src/**/*.test.ts', 'database/**/*.test.ts', 'scripts/**/*.test.ts'] } },
      { resolve: { alias }, test: { name: 'integration', environment: 'node', include: ['tests/integration/*.test.ts'], maxWorkers: 1, sequence: { concurrent: false }, testTimeout: 120_000, hookTimeout: 300_000 } },
    ],
  },
})
