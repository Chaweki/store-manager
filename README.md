# Store Manager

[![CI](https://github.com/Chaweki/store-manager/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Chaweki/store-manager/actions/workflows/ci.yml)

A back office for a small jewellery boutique: pieces, prices calculated from gold
rates, collections, photos and publication, with a minimal public catalogue that
shows only what has been published. The Manager interface is in English, French
and Arabic (right-to-left), with light and dark themes.

> **Everything here is fictional.** *Maison Ondaine* is an invented boutique. All
> products, prices, rates, accounts and images are synthetic. The application
> runs **locally only** (loopback addresses), and it is a portfolio project, not a
> production-ready product. See [Known limitations](#known-limitations).

![The Manager's calculated-price page, in English](docs/screenshots/manager-en-calculated-price.png)

## What it does

- **Products.** A list with search and filters, an editor with autosave and
  conflict detection, version history, and publish, hide and restore.
- **Calculated prices.** A price is calculated from a gold rate, an exchange rate
  and the store's rules. The owner approves it, then activates it, and confirms
  each step with their password. Every step re-checks that the rates and rules
  are still current.
- **Gold rates and exchange rates.** These are dated, sourced and checked for
  freshness before they can price anything.
- **Collections, a photo library and store settings.**
- **A dashboard** that lists what needs attention: drafts to complete, unpublished
  changes, rates that need checking.
- **A public catalogue** (French and Arabic) that can read only published pieces,
  through database views.

| | |
|---|---|
| ![Dashboard, Arabic, dark theme](docs/screenshots/manager-ar-dark-dashboard.png) | ![Product list, English](docs/screenshots/manager-en-products.png) |
| Dashboard: Arabic, right-to-left, dark theme | Product list: English |
| ![Collections, French](docs/screenshots/manager-fr-collections.png) | ![Public catalogue, French](docs/screenshots/catalogue-fr-home.png) |
| Collections: French | Public catalogue |

More screenshots are in [`docs/screenshots/`](docs/screenshots/). They include the
editor, version history, gold rates and a 390 px mobile view.

## Engineering highlights

- **The database enforces authorization, not just the application.** Each
  process connects with its own least-privilege login:
  - the Manager's login has narrow table and column grants, and makes its
    sensitive writes (products, publication, sessions, price activation)
    through `SECURITY DEFINER` functions with a pinned `search_path`;
  - the catalogue login can read only public views.

  Every new connection is checked for the expected identity before use.
  → [Database and authorization](docs/database-and-authorization.md)
- **The schema is verified, not trusted.** A verifier hashes the definition of
  every function and view in the live database and compares it with pinned values.
  It also checks grants, owners and login attributes: 21 checks before every start.
  → [Install, ledger, verifier and pins](docs/database-and-authorization.md#install-ledger-verifier-and-pins)
- **Exact pricing arithmetic.** Prices are calculated with exact fractions of
  `bigint`s and rounded only once, at the end. The browser shows a preview.
  The server recalculates the price from rates and rules it has locked, and
  refuses the save if the preview differs. Constraints and triggers check what
  is stored. The approval and activation steps detect stale rates, rules and
  engines.
  → [Pricing engine, with worked examples](docs/pricing-engine.md)
- **Concurrency and idempotency.** The system uses:
  - revisions, which give optimistic concurrency and autosave conflicts;
  - single-use draft nonces;
  - advisory locks;
  - idempotency receipts, so a retried request is replayed, not applied twice.

  Integration tests prove each of these against real PostgreSQL.
  → [Concurrency and idempotency](docs/concurrency-and-idempotency.md)
- **Fail-closed start-up.** Before Next.js starts, the launcher refuses:
  - a stopped database;
  - another database cluster;
  - a schema that fails verification;
  - a non-loopback address.

  The application then checks its configuration and secret at start-up, and
  the database identity on every new connection. → [Security](docs/security.md)
- **Three languages, one interface.** English is the default, with French and
  Arabic. Arabic switches the whole layout to right-to-left. The browser tests
  check every page for horizontal overflow at 320, 390, 768, 1024 and 1440 px
  and run axe's automated WCAG A/AA rules: at 390 and 1440 px on the Manager's
  pages, at all five widths on the catalogue's. Automated rules are not a full
  accessibility audit.

## Architecture at a glance

```mermaid
flowchart LR
  owner["Owner's browser"] -->|127.0.0.1:3430| mgr["Manager<br/>Next.js App Router"]
  visitor["Visitor's browser"] -->|127.0.0.1:3431| cat["Catalogue<br/>Next.js App Router"]
  mgr -->|"login djs_v3_manager:<br/>definer functions only"| db[("PostgreSQL 16 / 17<br/>127.0.0.1 only")]
  cat -->|"login djs_v3_storefront:<br/>public views only"| db
```

The stack:
- Next.js 16 (App Router), React 19 and TypeScript in strict mode;
- PostgreSQL 16 or 17 through `pg`, with no ORM;
- Vitest for tests, and Playwright with axe for browser tests.

Read more in [Architecture](docs/architecture.md).

## Quick start

You need Node.js 24, Docker and Google Chrome.

```bash
npm ci
npm run setup          # local database, schema, logins, owner account, verification
npm run dev            # Manager: http://127.0.0.1:3430/manager
```

Then, in a second terminal:

```bash
npm run demo:data      # fictional pieces, rates and a calculated price, entered through the Manager's own pages
npm run dev:catalogue  # catalogue: http://127.0.0.1:3431/fr and /ar
```

Sign in as `owner@store-manager.invalid`. `npm run setup` generates the password
and stores it outside the repository, in a file only you can read. It is never
printed. To run a local production build instead, use `npm run start:manager`
and `npm run start:catalogue`. Details and troubleshooting are in
[Local setup](docs/setup.md).

## Tests

| Command | What it runs |
|---|---|
| `npm test` | unit tests (Vitest) |
| `npm run test:integration -- --pg=17` | integration suites, each on a new disposable PostgreSQL server (`--pg=16` also supported) |
| `npm run test:e2e` | browser tests (Playwright, Chrome) against a disposable database |
| `npm run check:public` | the repository's confidentiality and secret-pattern check |

The CI workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on
GitHub Actions (Ubuntu, Node.js 24) and uses no secrets. All five of its jobs pass:

- **Type-check, lint, unit tests, build:** 1,894 unit tests, all passing, the
  confidentiality check and the production build. On Windows, 12 of the unit
  tests are skipped: file-permission tests that need POSIX file modes.
- **Integration (PostgreSQL 16)** and **Integration (PostgreSQL 17):** 8 suites
  and 200 tests on each version, all passing.
- **Browser workflows:** 67 tests passed against production builds of the
  Manager and the catalogue (`--lane-storefront --lane-manager-production`).
- **Browser workflows, live store mode:** 6 tests passed in the live-store lane
  (`--lane-storefront --lane-store-mode=live`).

The browser suite has 73 tests in 27 files (Chrome, against a disposable
PostgreSQL 17 database). Each browser lane skips only the tests written for the
other store mode: the 6 live-store tests in the production lane, and the 1
demonstration-only test in the live-store lane. Together the lanes run all 73.

## Documentation

| Document | For |
|---|---|
| [Architecture](docs/architecture.md) | processes, request path, module layout |
| [Database and authorization](docs/database-and-authorization.md) | logins, grants, definer functions, catalogue confinement, verifier |
| [Pricing engine](docs/pricing-engine.md) | inputs, exact arithmetic, three worked examples, staleness, approval and activation |
| [Concurrency and idempotency](docs/concurrency-and-idempotency.md) | revisions, nonces, locks, receipts, and the tests that prove them |
| [Security](docs/security.md) | the security model and every known limitation |
| [Local setup](docs/setup.md) | installation, data home, production build, troubleshooting |

## Known limitations

These are the main ones. The full list, with mitigations, is in
[Security → Known limitations](docs/security.md#known-limitations).

- **The database credential is the trust boundary.** Origin checks, sessions,
  nonces and re-authentication are enforced by the Manager process. Anyone who
  holds the Manager's database credential can call the database functions
  directly, and can then act as the owner without the password. Running locally
  does not remove this limitation; it only reduces who can reach the database.
- **Loopback HTTP only.** The session cookie has no `Secure` flag and there is
  no HSTS. A loopback port that is forwarded or tunnelled cannot be detected.
- **No separation of duties.** One owner both approves and activates a price.
- **No legal tax rule.** The tax rate is an input. The valuation basis is a
  reference value, not a verified acquisition cost.
- **The Arabic has not been reviewed** by a qualified translator, and some text
  stays in French. The catalogue is in French and Arabic only.
- **One local installation per machine.** The database container and volume
  have fixed names; checkouts share them. See
  [Setup → One database per machine](docs/setup.md#one-database-per-machine).
- **Next.js does not exit when the Manager's start-up check fails.** The process
  stays up and answers every request with HTTP 500. The launcher's checks run
  before Next.js starts.

## How this was built

This project was developed with substantial help from AI coding assistants
(Anthropic's Claude), working under my direction. I set the requirements and
made the product, design and security decisions. I approved each stage. The
assistants wrote much of the code, the tests and this documentation.

This repository is a cleaned extraction of a private experiment: internal
records and history were not carried over. All test results quoted here come
from runs that were actually executed.

## Licence

Copyright © 2026 Ahmed Chaouki Maamri. **All rights reserved.** The code is
published for review only; no licence to use, copy or modify it is granted. See
[LICENSE](LICENSE). Third-party fonts, icons and packages keep their own
licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
