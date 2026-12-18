# Database and authorization

The database is PostgreSQL 16 or 17, installed by a non-superuser installer login from 16 TypeScript migrations and a
profile of 22 hash-pinned SQL files under [`database/v3/profile`](../database/v3/profile/manifest.json). The profile
creates two runtime logins and nine NOLOGIN roles. The Manager's login can read the application tables and can write
mostly through SECURITY DEFINER functions, each owned by a dedicated NOLOGIN role and pinned to
`search_path = pg_catalog, pg_temp`. The catalogue's login can read ten security-barrier views and nothing else. Every
Manager write made under an owner session takes a hold that locks that live session in the same transaction. The application adds its own
checks on top: a database-backed session for every request, single-use nonces, and a fresh re-authentication for price
approval, price activation and the pricing reference writes. A verifier compares the installed database with a pinned
contract before the applications start.

## Roles and logins

The profile creates exactly these 11 roles (`V3_PROFILE_ROLES` in
[`database/v3/profile-manifest.ts`](../database/v3/profile-manifest.ts)). All of them are `NOSUPERUSER NOCREATEDB
NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`.

| Role | Login | Settings | Purpose |
|---|---|---|---|
| `djs_v3_manager` | yes | `statement_timeout 30s`, `idle_in_transaction_session_timeout 60s`, `lock_timeout 5s` | the Manager process |
| `djs_v3_storefront` | yes, `CONNECTION LIMIT 20` | `statement_timeout 10s`, `idle_in_transaction_session_timeout 30s`, `default_transaction_read_only on` | the catalogue process |
| `djs_v3_authority` | no | | owns the hold, the nonce functions and the homepage functions (profile file 20, kept unchanged; no route of this application calls them) |
| `djs_product_editor` | no | | owns the product write definers |
| `djs_draft_creator` | no | | owns draft creation and its receipts |
| `djs_runtime_auth` | no | | owns the sign-in, session and password definers |
| `djs_runtime_collections` | no | | owns collection deletion and the pricing row hold |
| `djs_runtime_media` | no | | owns photo creation |
| `djs_runtime_currency` | no | | owns the store currency and store settings writers |
| `djs_v3_media_gate` | no | | owns the media storage authorization functions |
| `djs_runtime_pricing` | no | | owns the pricing hold and the rate, rate source and store rules writers |

The installer is not created by the profile. It is a `LOGIN CREATEROLE` role that is not a superuser and owns the
database; `npm run setup` creates it with the container's superuser, which is used for nothing else
([`scripts/setup.ts`](../scripts/setup.ts)). After the install, the installer keeps exactly one ADMIN-only membership in
each profile role (`releaseSelfGrants` in [`database/v3/install.ts`](../database/v3/install.ts)). The runtime logins are
members of no role, and the per-connection identity check refuses them if they become one.

## Grants

`djs_v3_manager` ([`00-roles.sql`](../database/v3/profile/00-roles.sql) and later files):

- `SELECT` on every table of `public` that existed when the profile was installed, including `users` and
  `users_sessions`;
- `INSERT`, `UPDATE`, `DELETE` on two preference tables and `DELETE` on one lock table kept from the schema's origin;
- `INSERT` and some column `UPDATE`s on collections and scenes, and `INSERT`, `UPDATE`, `DELETE` on the collections'
  locale and version tables;
- `INSERT` on `gold_quotes`, `calculated_price_drafts`, `calculated_price_overlap_reviews`,
  `calculated_price_basis_acknowledgements` and `calculated_price_approvals`, and `UPDATE (superseded_at)` on four of
  them. Guard triggers check every such row (see [pricing-engine.md](pricing-engine.md));
- `SELECT` only on `djs_v3_holds` and `djs_v3_write_gate`;
- `EXECUTE` on the hold, the nonce functions and the definers listed below.

Product rows, product versions, product prices, activations, photos, sessions and passwords are written only through
definers.
The expected contract counts 163 effective privilege lines for `djs_v3_manager` and 43 for `djs_v3_storefront`
([`database/v3/expected-contract.json`](../database/v3/expected-contract.json)).

## SECURITY DEFINER functions

| Owner | Functions (all in `public` unless noted) |
|---|---|
| `djs_v3_authority` | `djs_v3_authority_hold`, `djs_v3_nonce_issue`, `djs_v3_nonce_consume`, `djs_v3_first_publication_record`, `djs_v3_homepage_*` |
| `djs_product_editor` | `djs_product_save_draft`, `_publish`, `_hide`, `_delete_draft`, `_restore_version`, `_move_to_collection`, `_activate_calculated_price`, and read functions such as `djs_product_operation_receipt` |
| `djs_draft_creator` | `djs_create_bilingual_draft`, `djs_get_creation_receipt` |
| `djs_runtime_auth` | `djs_auth_reserve_by_email`, `djs_auth_reserve_for_session`, `djs_auth_start_session`, `djs_auth_release_attempt`, `djs_auth_sign_out`, `djs_auth_change_password`, `djs_auth_end_other_sessions` |
| `djs_runtime_collections` | `djs_collection_delete`, `djs_runtime_pricing_hold` |
| `djs_runtime_media` | `djs_media_create` |
| `djs_runtime_currency` | `djs_store_currency_set`, `djs_store_settings_set` |
| `djs_runtime_pricing` | `djs_r29_pricing_hold`, `djs_r29_profile_create`, `djs_r29_profile_deactivate`, `djs_r29_rate_set`, `djs_r29_store_rules_set` |
| `djs_v3_media_gate` | `djs_storage.manager_may_access`, `djs_storage.storefront_may_read`, `djs_storage.manager_may_delete` |

Rules that hold for all of them:

- **Pinned search path.** Every function in `public` carries exactly `search_path = pg_catalog, pg_temp`, and the
  verifier refuses any other setting. Listing `pg_temp` last matters: without it, PostgreSQL searches the temporary
  schema first for relation and type names, so a temporary object could stand in for a real one inside a definer.
  [`15-search-path-hardening.sql`](../database/v3/profile/15-search-path-hardening.sql) adds the same pin to 21 trigger
  functions that the migrations created without one. PUBLIC also loses `TEMPORARY` on the database at install.
- **No PUBLIC execute.** The verifier refuses any definer that PUBLIC may execute (`definer-public-execute`).
- **Owners hold nothing else.** A definer owner gets only the column privileges its functions need (often `UPDATE` on
  one inert column, which PostgreSQL requires for a row lock).
- **Bounded waits.** The hold and the write definers cap `lock_timeout` at 5 seconds for their transaction (the
  product definers through a shared helper of
  [`02-001-product-editor.sql`](../database/v3/profile/02-001-product-editor.sql)).
- **Generated files.** Each SQL file states that its generator is not part of this repository. The files are
  installed as committed, and `manifest.json` pins their SHA-256.

The media gate functions were written for a managed object store. No application code calls them; with local media
storage they are installed and checked by the verifier only.

## Row-level security

Only one table uses it: [`17-media-storage-gate.sql`](../database/v3/profile/17-media-storage-gate.sql) enables row
level security on `djs_storage.media_identities` with a single `SELECT` policy for `djs_v3_media_gate`. The application
tables have no row-level security and no policy. Confinement comes from grants, views and definers instead.

## Catalogue confinement

[`14-storefront-confidentiality.sql`](../database/v3/profile/14-storefront-confidentiality.sql) revokes every privilege
of `djs_v3_storefront` on the base tables and grants `SELECT` on views created `WITH (security_barrier = true)` and
owned by the installer. Files 20 and 21 add or replace views, for a total of ten in the contract. Examples:

- `djs_v3_storefront_products` returns only rows with `_status = 'published'`, ordered by id. It exposes
  `pricing_method` as the constant `'fixed'` and `price_minor` as the price on sale (the activated calculated price,
  the fixed price, or a custom price with a reason). The custom price, its reason, the inactive prices and the
  activation id read as NULL.
- `djs_v3_storefront_product_locales` returns the French and Arabic texts of published products only.

The file checks itself at install: it fails if the login can still read any base table or column. The catalogue
process rewrites each public statement to name the views and refuses to send one that names any other relation
(`v3StorefrontStatement` in [`src/cms/storefront-pool.ts`](../src/cms/storefront-pool.ts)).

## Install, ledger, verifier and pins

`npm run setup` ([`scripts/setup.ts`](../scripts/setup.ts), [`database/v3/local.ts`](../database/v3/local.ts)):

1. checks the target before any change: a loopback host (`127.0.0.1`, `localhost` or `::1`), a database named
   `djs_v3_*`, PostgreSQL 16 or 17, the installer's attributes and ownership, no hosted-provider roles or schemas, no
   older authority, no test marker, no unexpected object, no default privileges that would grant new objects to other
   roles;
2. runs the pending migrations, one transaction each, recorded in `public.payload_migrations`
   ([`src/server/db/migrations.ts`](../src/server/db/migrations.ts));
3. runs the 22 profile files in manifest order, each in its own session and transaction. Each file's guard requires
   the installer to be itself (`session_user = current_user`), the target to be confirmed by name, and the ledger
   `public.djs_v3_install_ledger` to list exactly the previous files. Each file records itself last;
4. revokes `TEMPORARY` from PUBLIC and sets both runtime passwords as SCRAM verifiers, in one transaction;
5. runs the verifier and a sign-in with each runtime login.

A failed install cannot be resumed; the operator discards the cluster and starts again. Re-running `npm run setup` on
an installed database changes nothing and verifies again. Runtime passwords are never regenerated for an installed
database.

The ledger table is unreadable to both runtime logins. It records positions and file names, not file hashes, so a
complete ledger proves that every file ran once in order, not that every object is still what the file created.

The verifier ([`database/v3/verify.ts`](../database/v3/verify.ts), `npm run db:verify`) runs as the installer in one
`REPEATABLE READ READ ONLY` transaction that it rolls back. Its 21 named checks (counted in the source) cover:

- the profile files against the manifest hashes, and the ledger against the manifest;
- role attributes and settings, memberships in both directions, object creation rights, definer owners and PUBLIC
  execute;
- every function in `public` and `djs_storage`, compared by the SHA-256 of `pg_get_functiondef` with a pin: 97
  inherited pins ([`inherited-function-pins.json`](../database/v3/inherited-function-pins.json); 87 must be equal, 6
  differ by design, 4 must be absent) or 57 pins in `expected-contract.json`. A function without a pin fails;
- the views, pinned by the SHA-256 of `pg_get_viewdef`, and the absence of any catalogue privilege on base tables;
- the effective privileges of both runtime logins against the contract, with no grant option;
- the access paths outside schema privileges (large objects, foreign servers, parameter privileges, default
  privileges) in [`database/v3/provider-checks.ts`](../database/v3/provider-checks.ts).

The launcher runs the same verifier before it starts either application, and refuses to start on a failure.

```mermaid
flowchart LR
  mgr["djs_v3_manager<br/>(LOGIN)"]
  sf["djs_v3_storefront<br/>(LOGIN, read only)"]
  tables[("public tables")]
  pricing[("quote, draft, review,<br/>acknowledgement, approval tables")]
  views[["10 security-barrier views"]]
  hold["djs_v3_authority_hold<br/>nonce issue / consume"]
  defs["product, auth, collection, media,<br/>currency and pricing definers"]
  owners["NOLOGIN owners:<br/>djs_v3_authority, djs_product_editor,<br/>djs_draft_creator, djs_runtime_*"]
  installer["installer<br/>(CREATEROLE, owns the database)"]
  mgr -->|"SELECT"| tables
  mgr -->|"INSERT, UPDATE superseded_at<br/>(guard triggers check rows)"| pricing
  mgr -->|"EXECUTE"| hold
  mgr -->|"EXECUTE"| defs
  sf -->|"SELECT"| views
  hold -. "owned by" .-> owners
  defs -. "owned by" .-> owners
  owners -->|"narrow column privileges"| tables
  installer -->|"owns tables and views;<br/>ADMIN-only memberships"| owners
  views -->|"published rows only"| tables
```

## Application authorization

The schema has one user role, `owner`. Authorization rests on three mechanisms.

**Owner sessions.** A session is a row in `users_sessions`. The cookie (`payload-token`, a name kept for format
compatibility) carries an HS256-signed token that only names the user id and the session id
([`src/server/auth/session-token.ts`](../src/server/auth/session-token.ts)). Every request runs one statement that
requires the session row to exist, to expire after the database clock, and to belong to an active owner
([`src/server/auth/sessions.ts`](../src/server/auth/sessions.ts)). Sign-out deletes the row, so revocation is
immediate. A session lasts 8 hours. Five failed sign-ins lock the account for 15 minutes
([`src/server/auth/policy.ts`](../src/server/auth/policy.ts)).

**Session authority in the database.** Every Manager write made under a session takes a hold in its own transaction
before the definer or the guarded insert runs ([`01-session-authority.sql`](../database/v3/profile/01-session-authority.sql),
whose hold function file 19 replaces):

- the transaction must be `READ COMMITTED` and read-write, and may take only one hold;
- the write gate row, then the `users` row (an active owner), then the `users_sessions` row (unexpired) are locked
  `FOR SHARE` until the transaction ends, so a sign-out or deactivation either waits or wins;
- an advisory lock per owner serializes holds; at most 60 holds per session and 300 per owner in 60 seconds (`DG008`);
- the hold records the operation id, the target, the expected revision and a fingerprint of the request. The definer
  then accepts only a call that matches the hold.

Codes: `DG001` malformed request, `DG002` owner, session or second hold refused, `DG007` gate closed or wrong
transaction mode, `DG008` rate limit.

**Re-authentication.** Price approval, price activation and the four pricing reference writes require a session
signed in at most 5 minutes earlier, judged on the database clock (`SESSION_FRESHNESS_SQL`). The route checks early,
and the service or definer checks again inside the write transaction. `POST /manager/api/auth/reauth` takes the password again (counted by
the lockout) and rotates the session: the old row is deleted and a new one with a fresh sign-in time is inserted. A
session can approve at most once and activate at most once, and a session that approved cannot activate (unique
indexes and guard triggers on `auth_session_ref`). The same owner can do both with two re-authentications; this is not
a separation of duties between two people. A password change also requires the current password, and it ends every
other session of the owner ([`src/server/auth/login.ts`](../src/server/auth/login.ts)).

## Why connections are identity-checked on connect

A connection string names a login, but the login's server-side state can change: a role default, a startup option such
as `-c role=…`, a new membership, ownership of an object, or `session_replication_role = replica` (which disables the
guard triggers). Each of these would widen what the process can do without changing its code. So every new physical
connection runs one constant, schema-qualified statement before its first use
([`src/server/db/identity.ts`](../src/server/db/identity.ts)). It requires:

- `current_user`, `session_user` and the database to be the expected ones;
- `session_replication_role = 'origin'`, and no reachable role able to set it;
- no membership other than the allowed ones (none for the runtime logins);
- for the login and every role it can reach: no superuser, `CREATEDB`, `CREATEROLE`, replication or `BYPASSRLS`; no
  ownership of, `CREATE` on or `TEMPORARY` on the database; no `CREATE` on a schema; no owned relation, function or
  type;
- for the read-only policy: no write privilege, no sequence usage and no executable SECURITY DEFINER function.

The catalogue pool runs an equivalent read-only check and a check that only its views are readable. A refused
connection is closed and the error names the failed check, never a value. See [security.md](security.md) for what this
check does not cover.
