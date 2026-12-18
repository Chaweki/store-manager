import { defineConfig, devices } from '@playwright/test'

// The Store Manager browser lane (scripts/run-v3-e2e.ts, `npm run test:e2e`). The runner creates the disposable
// database, installs and verifies the V3 profile, starts the Manager as djs_v3_manager (and, with --lane-storefront, the
// storefront), then starts Playwright with their origins; it owns and stops all of them. e2e/native holds the workflow
// specs shared with the original lane (support.ts reads the lane's settings); e2e/v3 holds the V3 specs.
if (process.env.DJS_V3_E2E_LANE !== '1' || process.env.DJS_NATIVE_E2E_TOPOLOGY !== 'v3' || !process.env.DJS_NATIVE_E2E_MANAGER_ORIGIN) {
  throw new Error('Run the browser lane through npm run test:e2e, which owns its servers and database')
}

export default defineConfig({
  testDir: './e2e',
  testMatch: ['native/*.spec.ts', 'v3/*.spec.ts'],
  // One worker: the specs share one database and one owner account.
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  // No retries: a flaky test must show as a failure, not be hidden.
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/v3-e2e/results.json' }]],
  outputDir: 'test-results/v3-e2e',
  use: {
    baseURL: process.env.DJS_NATIVE_E2E_MANAGER_ORIGIN,
    channel: 'chrome',
    // No trace: a trace records typed values, and the owner's password is a secret of the run.
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    contextOptions: { reducedMotion: 'reduce' },
    // A stuck action fails within 90 s (a first `next dev` compile of a page takes seconds, not minutes).
    actionTimeout: 90_000,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } } },
  ],
})
