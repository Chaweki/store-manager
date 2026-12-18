import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

// Same presets as web/ (eslint-config-next 16 flat configs).
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', '.next-storefront/**', '.next-manager/**', '.next-analyze*/**', 'node_modules/**', 'public/**', 'test-results/**', 'playwright-report/**', 'artifacts/**']),
])

export default eslintConfig
