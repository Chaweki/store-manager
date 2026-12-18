import { spawn } from 'node:child_process'
import nextEnv from '@next/env'

import { preflightStorefront } from './storefront-preflight.mjs'

nextEnv.loadEnvConfig(process.cwd(), false)
const { runtimeIdentity } = await import('../src/cms/runtime-boundary.ts')
// Every identity checks the deployment's store mode (an unknown value, or live outside the storefront, refuses).
const { assertStoreModeEnvironment } = await import('../src/cms/store-mode.ts')
let refused = false
try {
  assertStoreModeEnvironment(process.env)
  if (runtimeIdentity() === 'storefront') await preflightStorefront()
} catch (error) {
  // A store-mode refusal names its codes (never a configured value); any other failure stays unexplained, as before.
  if (error instanceof Error && /^(?:Live store mode refused|Invalid DJS_STORE_MODE)/.test(error.message)) console.error(error.message)
  console.error('Runtime preflight failed; Next was not started')
  // An exit code, not process.exit(): on Windows, process.exit() this early (a store-mode refusal, before any I/O) trips a
  // libuv assertion (src\win\async.c) and exits 0xC0000409 instead of 1 (observed with Node 24.19, live-mode browser lane).
  process.exitCode = 1
  refused = true
}

if (!refused) {
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3421', ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.on('error', () => { console.error('Unable to start Next'); process.exitCode = 1 })
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
}
