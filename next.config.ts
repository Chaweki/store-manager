import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const dirname = path.dirname(fileURLToPath(import.meta.url))

// The browser lane only (scripts/run-v3-e2e.ts sets it for its own `next dev` Manager): keep every route it compiled,
// instead of dropping inactive ones, so a route the lane's warm-up compiled is not compiled again in the middle of a
// spec (a recompile can make `next dev` reload the open pages). `next dev` only; builds ignore it, and a live store
// refuses to start with it (src/cms/store-mode.ts).
const keepDevRoutes = process.env.DJS_E2E_KEEP_DEV_ROUTES === '1'

// One codebase, two builds: DJS_RUNTIME_IDENTITY=manager (the back office, /manager) and
// DJS_RUNTIME_IDENTITY=storefront (the public, published-only catalogue). Each build gets its own output folder.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  ...(keepDevRoutes && { onDemandEntries: { maxInactiveAge: 4 * 60 * 60 * 1000, pagesBufferLength: 500 } }),
  ...(process.env.DJS_RUNTIME_IDENTITY === 'storefront' && { distDir: '.next-storefront' }),
  ...(process.env.DJS_RUNTIME_IDENTITY === 'manager' && { distDir: '.next-manager' }),
  images: {
    formats: ['image/avif', 'image/webp'],
    unoptimized: true,
  },
  reactStrictMode: true,
  outputFileTracingRoot: dirname,
  turbopack: {
    root: dirname,
  },
  async redirects() {
    // The catalogue opens in French, the store's first language; the Manager's address opens the Manager.
    return [{ source: '/', destination: process.env.DJS_RUNTIME_IDENTITY === 'storefront' ? '/fr' : '/manager', permanent: false }]
  },
}

export default nextConfig
