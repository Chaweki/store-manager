import type { Config } from 'tailwindcss'

// Tailwind supplies the base reset (preflight) both applications start from; their own stylesheets do the rest.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: { extend: {} },
  plugins: [],
}

export default config
