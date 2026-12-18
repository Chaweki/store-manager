# Third-party notices

The code of this repository is not open source (see [LICENSE](LICENSE)). It uses
the third-party components below, each under its own licence. Their licence
texts ship with each package in `node_modules/<package>/` after `npm ci`, or in
this repository where a file is copied into it.

## Bundled in this repository

| Component | Files | Licence | Copyright |
|---|---|---|---|
| Alexandria (font) | `src/lib/font-assets/Alexandria[wght].ttf` | SIL Open Font License 1.1 ([text](src/lib/font-assets/alexandria-OFL.txt)) | The Alexandria Project Authors |
| Amiri (font) | `src/lib/font-assets/Amiri-*.ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/amiri-OFL.txt)) | The Amiri Project Authors |
| Italiana (font) | `src/lib/font-assets/Italiana-Regular.ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/italiana-OFL.txt)), Reserved Font Name "Italiana" | Santiago Orozco |
| Newsreader (font) | `src/lib/font-assets/Newsreader[opsz,wght].ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/newsreader-OFL.txt)) | The Newsreader Project Authors |
| Onest (font) | `src/lib/font-assets/Onest[wght].ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/onest-OFL.txt)) | The Onest Project Authors |
| Readex Pro (font) | `src/lib/font-assets/ReadexPro[HEXP,wght].ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/readexpro-OFL.txt)), Reserved Font Name "RevReading Lexend" | The Readex Pro Project Authors |
| Unbounded (font) | `src/lib/font-assets/Unbounded[wght].ttf` | SIL OFL 1.1 ([text](src/lib/font-assets/unbounded-OFL.txt)) | The Unbounded Project Authors |
| Phosphor Icons (icon paths) | `src/components/manager/v2/icon-glyphs.json` | MIT ([text](src/components/manager/v2/phosphor-LICENSE.txt)) | Phosphor Icons |

The fonts are unmodified and are served to the browser as they are.

## Runtime dependencies (installed by npm)

Counted with `npm ls --omit=dev --all` on Windows x64 (50 packages):

| Licence | Packages |
|---|---|
| MIT (35) | next, @next/env, @next/swc-* (platform binary), react, react-dom, scheduler, styled-jsx, client-only, postcss, nanoid, pg, pg-pool, pg-protocol, pg-types, pg-connection-string, pg-cloudflare, pgpass, postgres-array, postgres-bytea, postgres-date, postgres-interval, pino, pino-abstract-transport, pino-std-serializers, @pinojs/redact, sonic-boom, thread-stream, real-require, on-exit-leak-free, atomic-sleep, process-warning, quick-format-unescaped, safe-stable-stringify, xtend, @img/colour |
| Apache-2.0 (7) | sharp, detect-libc, @swc/helpers, baseline-browser-mapping, playwright, playwright-core, @playwright/test (an optional peer of next that npm resolves in this tree) |
| ISC (4) | pg-int8, picocolors, semver, split2 |
| BSD-3-Clause (1) | source-map-js |
| 0BSD (1) | tslib |
| CC-BY-4.0 (1) | caniuse-lite (browser support data) |
| Apache-2.0 AND LGPL-3.0-or-later (1) | @img/sharp-&lt;platform&gt; (sharp's prebuilt binary) |

**sharp and libvips.** `sharp` (Apache-2.0) loads a prebuilt binary package,
`@img/sharp-<platform>`, which contains libvips, licensed under
LGPL-3.0-or-later. npm downloads it at install time; this repository does not
store or modify it. On Linux the library comes as a separate package,
`@img/sharp-libvips-<platform>` (LGPL-3.0-or-later).

Development tools (TypeScript, ESLint, Vitest, Playwright, axe-core, Tailwind
CSS, tsx and their dependencies) are used only to build and test the project
and are not part of the application that runs.
