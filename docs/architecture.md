# Architecture

This repository holds a back office for a jewellery store (the Manager) and a minimal public catalogue, both built from
one Next.js 16 App Router code base with React 19 and strict TypeScript, and both reading one local PostgreSQL 16 or 17
database through raw `pg`. The process identity is chosen by an environment variable: the same code base is built and
run either as the Manager or as the catalogue, never both in one process, and each identity reaches the database through
its own least-privilege login. Everything runs on the developer's machine on loopback addresses. There is no cloud deployment, and the project is a showcase, not a
production system.

## Processes and runtime identities

| Process | Command | Address | Identity | Database login |
|---|---|---|---|---|
| PostgreSQL 17 container | `npm run setup` (starts [`docker-compose.yml`](../docker-compose.yml)) | `127.0.0.1:5433` by default | n/a | owns the data |
| Manager (development) | `npm run dev` | `http://127.0.0.1:3430` | `manager` | `djs_v3_manager` |
| Manager (local production build) | `npm run start:manager` | `http://127.0.0.1:3430` | `manager` | `djs_v3_manager` |
| Catalogue (development) | `npm run dev:catalogue` | `http://127.0.0.1:3431` | `storefront` | `djs_v3_storefront` |
| Catalogue (local production build) | `npm run start:catalogue` | `http://127.0.0.1:3431` | `storefront` | `djs_v3_storefront` |

All four application commands go through [`scripts/dev-v3.ts`](../scripts/dev-v3.ts). Before it starts Next, the
launcher:

1. refuses stray `.env` files, a missing or foreign database container, and a port that is already taken;
2. connects as the installer login, checks the target database (`inspectTarget` in
   [`database/v3/local.ts`](../database/v3/local.ts)) and runs the database verifier
   ([`database/v3/verify.ts`](../database/v3/verify.ts)), which must pass;
3. reads the runtime login's password and, for the Manager, the session signing secret from the data home (see
   [security.md](security.md)), and builds the child process's whole environment from a short list of operating-system
   variables plus the identity's own settings ([`scripts/v3-manager-process.ts`](../scripts/v3-manager-process.ts),
   [`scripts/v3-storefront-process.ts`](../scripts/v3-storefront-process.ts));
4. waits for readiness. The Manager is ready only when its login page answers 200 and a sign-in probe with an unknown
   address answers 401, which proves that the process reached its database through its own login. The catalogue is
   ready when `/fr` and `/ar` both answer 200.

A production build is built with `npm run build` and served by `npm start`, which runs
[`scripts/start.mjs`](../scripts/start.mjs). That script checks the store mode (and, for the catalogue, a database
preflight) before it spawns `next start -H 127.0.0.1 -p 3421`. The launcher appends `-p 3430` or `-p 3431`; the last
`-p` wins. A Manager production build may write only with `DJS_LOCAL_PRODUCTION_WRITES=1` and only when every trusted
origin is a plain-HTTP loopback origin (`localProductionWrites` in
[`src/cms/runtime-boundary.ts`](../src/cms/runtime-boundary.ts)).

Each identity builds into its own directory (`.next-manager` or `.next-storefront`, set in
[`next.config.ts`](../next.config.ts)). The `/` path redirects to `/manager` or `/fr`.

```mermaid
flowchart LR
  owner["Owner's browser"] -->|"http://127.0.0.1:3430"| mgr
  visitor["Visitor's browser"] -->|"http://127.0.0.1:3431"| cat
  subgraph mgr["Manager process (identity: manager)"]
    mproxy["src/proxy.ts"] --> mroutes["route handlers<br/>src/app/(manager)"] --> mmods["src/cms, src/server/modules,<br/>src/writer"] --> mpool["native pool<br/>src/server/db/pool.ts"]
  end
  subgraph cat["Catalogue process (identity: storefront)"]
    cproxy["src/proxy.ts"] --> cpages["fr / ar pages<br/>src/app/[locale]"] --> cpool["storefront pool<br/>src/cms/storefront-pool.ts"]
  end
  subgraph pg["PostgreSQL container, 127.0.0.1 only"]
    db[("djs_v3_* database")]
  end
  mpool -->|"login djs_v3_manager<br/>identity checked per connection"| db
  cpool -->|"login djs_v3_storefront<br/>read-only check per connection"| db
  launcher["scripts/dev-v3.ts"] -.->|"installer login:<br/>inspect and verify before start"| db
```

## Start-up checks

Start-up fails closed. The relevant checks, in order:

| Where | Check | Effect of a refusal |
|---|---|---|
| `runtimeIdentity` ([`runtime-boundary.ts`](../src/cms/runtime-boundary.ts)) | refuses a `DJS_DATABASE_MODE` other than `local` or `test`, an unknown `DJS_RUNTIME_IDENTITY`, and a hosting-platform variable (`VERCEL`) without an identity | throws |
| [`scripts/start.mjs`](../scripts/start.mjs) | store mode; for the catalogue, a preflight that connects with the catalogue's checks (and, in live mode, checks the public rows) | exit code 1, Next is not spawned |
| [`src/instrumentation.ts`](../src/instrumentation.ts), storefront | media storage settings, storefront readiness, live-mode data check | the hook throws |
| [`src/instrumentation.ts`](../src/instrumentation.ts), Manager | credential files, then `managerStartupProblem` and the database readiness check ([`src/cms/manager-startup.ts`](../src/cms/manager-startup.ts)) | the hook throws |

`managerStartupProblem` refuses a database authority other than `v3`, a configuration where native writes are not
allowed (`nativeWriteMode` returns null), an invalid database or media configuration, and a session signing secret
that is missing, shorter than 32 characters or a known placeholder. A comment in `instrumentation.ts` records an
observed behaviour of Next 16.4.5: when this hook throws under `next start`, the process does not exit; it answers 500
to every request. Either way it serves nothing.

## Request path

Every request passes the same layers. The Manager's write routes add their own checks on top.

1. **Proxy** ([`src/proxy.ts`](../src/proxy.ts)). `runtimeRouteRefusal` decides first:
   - in the catalogue identity, `/manager`, `/api`, `/admin`, the preview paths and every method other than GET or
     HEAD answer 404;
   - `/api` and `/admin` answer 404 in every identity;
   - in the Manager identity, an unsafe method answers 403 unless the path is on an explicit allow-list (sign-in and
     sign-out, product, collection, photo, currency, settings, pricing and account writes, most of them only where
     native writes are allowed).

   In live mode, demonstration photo paths answer 404. Then every unsafe request under `/manager/api` (and `/api`,
   `/admin`) needs a trusted `Origin` header, or it answers 403. Every response receives the security headers,
   including a Content-Security-Policy with a fresh nonce ([`src/cms/security-headers.ts`](../src/cms/security-headers.ts)).
2. **Route handler** (`src/app/(manager)/manager/api/**/route.ts`). A typical write route checks the origin again,
   authenticates the session cookie against the database (`checkedOwnerSession`), consumes a single-use nonce where
   the route uses one, reads a size-bounded body, parses it strictly, and for price approval, price activation and the
   pricing reference writes, checks that the session is fresh (signed in less than five minutes ago on the database
   clock). Error texts are fixed and echo no input.
3. **Modules**. Business services live in `src/cms` and `src/server/modules`; product operations in `src/writer` run
   inside the Manager process ([`src/writer/v3-operations.ts`](../src/writer/v3-operations.ts)). Pure logic (pricing,
   currencies, exact rationals) lives in `src/domain` and imports no database or network code.
4. **Pool** ([`src/server/db/pool.ts`](../src/server/db/pool.ts)). Each new physical connection must pass the identity
   policy of [`src/server/db/identity.ts`](../src/server/db/identity.ts) before its first use. The Manager's provider
   also prefixes every transaction with `RESET ALL; SET LOCAL ROLE NONE; SET LOCAL search_path = pg_catalog, public,
   pg_temp`, and refuses any statement outside a transaction.
5. **Database functions**. A write made under a session first takes a hold in the same transaction
   (`djs_v3_authority_hold`, or `djs_runtime_authority_hold` for writes not bound to one product), then calls a
   SECURITY DEFINER function or inserts into a table whose guard triggers check the row. Sign-in and sign-out use their
   own definers. See [database-and-authorization.md](database-and-authorization.md).

### Write path of a product save

The editor's autosave sends a `PUT /manager/api/products/:id`. The sequence below follows
[`src/components/manager/product-editor-save.ts`](../src/components/manager/product-editor-save.ts), the route in
`src/app/(manager)/manager/api/products/[id]/route.ts`, [`src/writer/manager-forward.ts`](../src/writer/manager-forward.ts)
and [`src/writer/v3-operations.ts`](../src/writer/v3-operations.ts).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (editor)
  participant P as proxy.ts
  participant R as PUT route
  participant W as in-process operation
  participant D as PostgreSQL
  B->>P: PUT body, header x-djs-nonce-issue: 1
  P->>R: route allowed, Origin trusted
  R->>D: djs_v3_nonce_issue(owner, session, binding digest)
  R-->>B: nonce
  B->>P: PUT the same bytes, header x-djs-nonce
  P->>R: route allowed, Origin trusted
  R->>D: authenticate session (one statement)
  R->>D: djs_v3_nonce_consume (own transaction, committed first)
  R->>W: product.saveDraft(operationId, expectedRevision, fields)
  W->>D: BEGIN ISOLATION LEVEL READ COMMITTED
  W->>D: djs_v3_authority_hold(owner, session, audience, operationId, product, expectedRevision, request)
  W->>D: djs_product_save_draft(...): owner and session FOR SHARE, advisory lock, receipt, revision check, write
  W->>D: COMMIT (outcome checked)
  W-->>R: saved, replayed, refused or outcome unknown
  R-->>B: 200, 409 (stale revision), 429 (hold limit) or 503
```

A price activation follows the same path from step 9, with audience `product.activateCalculatedPrice` and the definer
`djs_product_activate_calculated_price`, but without a nonce and with the freshness check instead. The activation route
creates a new operation id for every request.

## Module layout

| Path | Contents |
|---|---|
| `src/app/(manager)` | Manager pages and API routes |
| `src/app/[locale]` | the published catalogue (`fr`, `ar`) |
| `src/app/jewelry-media/[id]/route.ts` | photo delivery |
| `src/proxy.ts`, `src/instrumentation.ts` | request gate and start-up hook |
| `src/cms` | services, route helpers, start-up checks, security headers, store mode |
| `src/server/auth` | sessions, password hashing, cookies, re-authentication |
| `src/server/db` | the pool, the identity policy, transactions, migrations runner |
| `src/server/modules` | database reads and writes by feature (products, prices, collections, media, store) |
| `src/writer` | product operations, run in the Manager process |
| `src/domain` | pure logic: pricing engines, currency registry, exact rationals, engine acceptance |
| `src/components/manager`, `src/components/catalogue` | UI components |
| `src/i18n`, `src/components/manager/i18n` | catalogue texts and Manager translations |
| `src/migrations` | 16 TypeScript schema migrations and their index |
| `database/v3` | the database profile (22 SQL files), installer, verifier and expected contract |
| `scripts` | setup, launcher, verifier entry point, owner bootstrap, demo data, checks |
| `tests/integration`, `e2e/v3` | database-backed integration tests and Playwright tests |

## Internationalization

The Manager is available in English, French and Arabic ([`src/components/manager/language.ts`](../src/components/manager/language.ts)):

- English is the default when no valid language cookie exists (`djs_manager_language`). The cookie is a display
  preference only.
- The interface strings are written in French in the source code. The French string is the message key: the
  catalogues map each French message to its English and Arabic text
  ([`src/components/manager/i18n/translate.ts`](../src/components/manager/i18n/translate.ts), with the translations
  under `src/components/manager/i18n/en` and `src/components/manager/i18n/ar`). Placeholders `{0}`, `{1}` let a
  translation reorder values; messages that the code builds from template strings are recognised by catalogued
  patterns.
- A missing translation falls back to the French text, marked `lang="fr"` and, in Arabic, isolated left to right. It
  is never blank and never shows a key.
- Arabic renders with `<html lang="ar" dir="rtl">` from the first paint, because the layout reads the cookie on the
  server.
- [`docs/i18n/arabic-catalogue-status.md`](i18n/arabic-catalogue-status.md), generated by
  `scripts/manager-i18n-report.ts`, reports 2001 interface messages, all with an Arabic text, and states that no
  qualified reviewer has checked the Arabic yet. The code marks it as provisional (`ARABIC_REVIEW` in `translate.ts`).
- Light, dark and system themes are kept the same way, in a cookie that the Manager layout reads
  ([`src/components/manager/theme.ts`](../src/components/manager/theme.ts)).

## The published catalogue

The catalogue serves two languages, French and Arabic (`CATALOGUE_LOCALES` in
[`src/components/catalogue/locales.ts`](../src/components/catalogue/locales.ts)); any other locale answers 404. Each
language has its own root layout with `lang` and `dir` set ([`src/app/[locale]/layout.tsx`](<../src/app/[locale]/layout.tsx>)).
Pages: the catalogue, collections, a collection, and a product page. Every page is rendered per request
(`force-dynamic`), so each response carries its own CSP nonce. In the default demonstration mode every page is marked
`noindex`. Light and dark follow the visitor's system setting in CSS; the catalogue renders no inline script. The interface texts are in
[`src/i18n/messages.ts`](../src/i18n/messages.ts), with French as the source.

The catalogue reads only published rows. It does so as `djs_v3_storefront`, which can read ten security-barrier views
and no base table. The products view exposes the price on sale and hides the pricing inputs
([`database/v3/profile/14-storefront-confidentiality.sql`](../database/v3/profile/14-storefront-confidentiality.sql)).
Every public statement runs inside a guarded read-only transaction. The catalogue has no write route: every request
whose method is not GET or HEAD answers 404.

The Manager process never serves the public catalogue (in its identity the catalogue is closed). Its « View storefront »
links therefore point at the catalogue process: the launcher sets `DJS_CATALOGUE_ORIGIN` (`http://127.0.0.1:3431`), and
[`src/cms/catalogue-origin.ts`](../src/cms/catalogue-origin.ts) uses it only when it is a plain-HTTP loopback origin.
The catalogue publishes no structured data (JSON-LD) and no social preview image, in either store mode.

## Traces of Payload CMS

The application started on Payload CMS 3 with its PostgreSQL adapter. Payload was then replaced, one module at a
time and without rewriting the data, by the native modules described above; it is no longer a dependency. Its traces
are kept on purpose, for compatibility with the existing schema and data:

- the schema and its 16 migrations, in Payload's shapes: version tables such as `_jewelry_products_v`, and the
  `payload_migrations` ledger;
- the `users` and `users_sessions` tables, and the session cookie's name, `payload-token`;
- comments that compare a native module with "the Payload route" or with Payload's behaviour: they record which
  behaviour was kept and which was deliberately made stricter.

## Where to go next

- [database-and-authorization.md](database-and-authorization.md): roles, grants, definers, the profile installer and
  verifier, and how sessions authorize writes.
- [pricing-engine.md](pricing-engine.md): the price formula, rounding, staleness and the approval workflow.
- [concurrency-and-idempotency.md](concurrency-and-idempotency.md): revisions, nonces, holds, locks and receipts.
- [security.md](security.md): the security model and its known limitations.
