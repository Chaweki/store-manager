# Security

This document describes the security model of the local showcase and its known limitations. The model is defence in
depth on one machine: both applications and the database listen on loopback only; secrets live in owner-only files
outside the repository; each process uses a least-privilege database login whose identity is checked on every new
connection; writes go through SECURITY DEFINER functions with a pinned `search_path`; and the application adds origin
checks, database-backed sessions, single-use nonces and fresh re-authentication for sensitive actions. Start-up fails
closed when any of these preconditions is missing. The project is not production-ready, and no cloud deployment
exists. The most important limitation, L-1, is that the database trusts anyone who holds the Manager's database
credential as much as it trusts the Manager.

## Security model

### Loopback only

- Next is started with `-H 127.0.0.1` ([`scripts/start.mjs`](../scripts/start.mjs),
  [`scripts/dev-v3.ts`](../scripts/dev-v3.ts)).
- The PostgreSQL container publishes its port on `127.0.0.1` only ([`docker-compose.yml`](../docker-compose.yml)).
- The installer refuses any database host other than `127.0.0.1`, `localhost` or `::1`
  ([`database/v3/local.ts`](../database/v3/local.ts)). The native pool accepts only plain TCP to `127.0.0.1` or
  `localhost` ([`src/server/db/pool.ts`](../src/server/db/pool.ts)).
- The Manager's trusted origins are `http://127.0.0.1:<port>` and `http://localhost:<port>`. A Manager production
  build may write only when every trusted origin is a loopback HTTP origin.

### Secrets in a data home outside the repository

The data home is `DJS_V3_HOME`, or `%LOCALAPPDATA%\StoreManager\data` on Windows, or `~/.local/share/store-manager`
elsewhere ([`database/v3/credentials.ts`](../database/v3/credentials.ts)). It is refused when it overlaps the
repository or one of its worktrees, or when its path goes through a symbolic link or junction. Secret files are created
exclusively, made owner-only (mode 0600 in a 0700 directory on POSIX; a single access entry for the current user on
Windows), checked, and only then written. A file that is no longer owner-only is refused, never repaired. The data home holds:

- the development settings: database port, container superuser password, installer password, and the development
  owner account's e-mail address and password;
- `<database>.runtime.env`: the two runtime logins' passwords (24 random bytes each), bound to the database, host, port
  and cluster identifier. They are never regenerated for an installed database;
- `<database>.manager.env`: the session signing secret (32 random bytes), written once and never rotated by the
  tooling.

The database stores the runtime passwords as SCRAM verifiers ([`scripts/scram-verifier.ts`](../scripts/scram-verifier.ts)).
The launcher refuses to start when `.env` files that Next would load exist in the checkout, and builds the child's
environment from a short allow-list of operating-system variables plus the identity's settings.

### Least-privilege logins and per-connection checks

The Manager uses `djs_v3_manager` and the catalogue uses `djs_v3_storefront`; neither can create objects, own
anything, or become another role ([database-and-authorization.md](database-and-authorization.md)). Every new physical
connection must pass an identity check before its first use: expected user and database, no extra membership, no
dangerous attribute, no ownership or `CREATE`, no `TEMPORARY`, `session_replication_role = 'origin'`, and for the
catalogue a read-only rule ([`src/server/db/identity.ts`](../src/server/db/identity.ts),
[`src/cms/storefront-pool.ts`](../src/cms/storefront-pool.ts)). The Manager's pool also starts every transaction with
`RESET ALL; SET LOCAL ROLE NONE; SET LOCAL search_path = pg_catalog, public, pg_temp`. Settings and role left on a
connection are reset, and the pinned path keeps leftover temporary objects from redirecting a statement. A code comment
in `pool.ts` notes what it does not remove: temporary objects, session advisory locks, prepared statements, held
cursors and LISTEN registrations.

### Definers with a pinned search path

All definers run with `search_path = pg_catalog, pg_temp` and schema-qualified names, so a temporary object cannot
replace a relation, type or function inside them. PUBLIC has no `TEMPORARY` on the database and no `EXECUTE` on
definers. The verifier pins every function in `public` and `djs_storage`, and every view, by hash, and the launcher
runs it before either application starts.

### Request checks

- **Route admission.** The proxy refuses `/api` and `/admin` everywhere, every method other than GET or HEAD in the
  catalogue, and every unsafe Manager request whose path is not on an explicit allow-list
  ([`src/cms/runtime-boundary.ts`](../src/cms/runtime-boundary.ts)).
- **Origin.** Every unsafe request under `/manager/api` needs a trusted `Origin`; the proxy and the route both check
  it.
- **Sessions.** Each Manager request that needs a session checks its cookie against `users_sessions` and an active
  owner in the database;
  the signed token is only a pointer to a session row ([`src/server/auth/sessions.ts`](../src/server/auth/sessions.ts)).
- **Passwords.** PBKDF2-HMAC-SHA256 with 600,000 iterations and constant-time comparison. A code comment in
  [`src/server/auth/login.ts`](../src/server/auth/login.ts) states that an unknown e-mail, a wrong password, an
  inactive account and a locked account all take the same PBKDF2 time, and that answers do not say whether the account
  exists. At most
  two computations run at once, with eight waiting. Five failed attempts lock the account for 15 minutes. New
  passwords need at least 16 characters ([`src/server/auth/password.ts`](../src/server/auth/password.ts),
  [`src/server/auth/policy.ts`](../src/server/auth/policy.ts)).
- **Re-authentication.** Price approval, price activation and the four pricing reference writes need a sign-in at
  most 5 minutes old on the database clock; re-authentication rotates the session. A password change needs the current
  password and ends every other session.
- **Nonces.** Product creation and saves, and the pricing reference writes, need a single-use nonce bound to the
  session, method, path and body.
- **Bodies and errors.** The four pricing reference writes read at most 4,096 bytes of JSON once and parse it against a
  strict schema ([`src/cms/manager-json-nonce.ts`](../src/cms/manager-json-nonce.ts)). The authentication routes accept
  JSON only, with a bounded body, `Cache-Control: no-store` and static texts
  ([`src/cms/native-auth.ts`](../src/cms/native-auth.ts)).

### Cookies

The session cookie is `payload-token=<token>; Path=/; Expires=…; Max-Age=…; HttpOnly; SameSite=Lax`, with `Secure`
only when the trusted origins are HTTPS, and no `Domain` ([`src/server/auth/session-cookie.ts`](../src/server/auth/session-cookie.ts)).
`Max-Age` makes the cookie end with the 8-hour session regardless of the browser clock. Sign-out sends an expired
cookie with the same attributes. The language and theme cookies are display preferences only.

### Content Security Policy and headers

Every response the proxy handles (every path except `_next/static`, `_next/image` and `favicon.ico`), refusals
included, gets these headers ([`src/cms/security-headers.ts`](../src/cms/security-headers.ts)):

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'self'`; `script-src 'self' 'nonce-<16 random bytes>' 'strict-dynamic'` (plus `'unsafe-eval'` under `next dev`); `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self'`; `connect-src 'self'`; `object-src 'none'`; `base-uri 'none'`; `form-action 'self'`; `frame-ancestors 'none'`; `upgrade-insecure-requests` over HTTPS only |
| `X-Frame-Options` | `DENY`: no page may be framed |
| `Referrer-Policy` | `strict-origin-when-cross-origin` (catalogue), `same-origin` (Manager) |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `X-Content-Type-Options` | `nosniff` |
| `Strict-Transport-Security` | `max-age=31536000`, never under `next dev`; only for a live-mode catalogue or a Manager whose trusted origins are HTTPS |

The nonce is new for every request; pages are rendered per request so Next applies it. The application renders no
inline script of its own (`HASHED_INLINE_SCRIPTS` is empty). [`next.config.ts`](../next.config.ts) disables the
`X-Powered-By` header. [`e2e/v3/30-security-headers.spec.ts`](../e2e/v3/30-security-headers.spec.ts) loads every page
type of both applications in a real browser, collects CSP violations, checks that every header equals the computed
one, and checks that every server-rendered script carries the nonce. The same file runs 28 authentication checks over
HTTP, including cookie attributes, the origin gate and the lockout.

### Store mode

`DJS_STORE_MODE` is `demonstration` (the default) or `live`; any other value is refused
([`src/cms/store-mode.ts`](../src/cms/store-mode.ts)). Live mode is refused outside the catalogue identity, outside a
production build, without a valid public HTTPS origin, with the fixture catalogue, a disabled public catalogue, a
fixture homepage or gallery, a test database or development routes. It is also refused, at start-up and on every
public catalogue read, while the database still holds demonstration data: the fictional store name, a `DEMO-`
reference or a demonstration slug. In live mode, demonstration photo paths answer 404. Nothing in the repository turns
live mode on.

### Fail-closed start-up

The launcher runs the verifier and refuses to start on a failure. `scripts/start.mjs` sets exit code 1 and does not
start Next on a store-mode or preflight refusal. The instrumentation hook throws on an invalid Manager configuration,
a short or placeholder signing secret, an unreachable database, refused credentials or a failed identity check
([`src/cms/manager-startup.ts`](../src/cms/manager-startup.ts)). During a request, a database failure while
authenticating throws instead of being read as "no user", and a database interruption during a save answers a
refusal, never a success, and writes nothing ([`e2e/v3/23-security-resilience.spec.ts`](../e2e/v3/23-security-resilience.spec.ts)).

## Known limitations

**L-1. The database credential is the trust boundary.** Application authorization protects requests that go through
the Manager: origin checks, session cookies, nonces and re-authentication are enforced by the Manager process. Anyone
who holds the Manager's database credential (or another trusted database credential, such as the installer's) can call
the database functions directly. The database cannot tell the Manager process from another client using that
credential. Tests demonstrate this on purpose ([`tests/integration/v3-profile.test.ts`](../tests/integration/v3-profile.test.ts),
[`tests/integration/multi-currency-services.test.ts`](../tests/integration/multi-currency-services.test.ts),
[`tests/integration/pricing-chain.test.ts`](../tests/integration/pricing-chain.test.ts)): with the Manager credential
alone, a client can read an owner's stored password hash and salt and create an owner session without the password,
take a hold for a live session id read from `users_sessions` without its cookie, and, under such a hold, call a pricing
definer with no nonce and no freshness check. The hold proves
that a live owner session exists, not that the caller holds its cookie
([`01-session-authority.sql`](../database/v3/profile/01-session-authority.sql)). Running locally does not remove this
limitation; it only reduces who can reach the database. Mitigations: the credential is in an owner-only file outside
the repository, the database listens on loopback, the login cannot change the schema or its own privileges, every hold
is recorded and nothing in the profile deletes it, the hold rate limits apply to direct callers too, and the guard triggers still enforce the data
invariants.

**L-2. Identity is checked once per physical connection.** There is no re-check during a connection's life. The
Manager's pool replaces a connection after 30 minutes by default; the catalogue pool sets no maximum lifetime and
closes connections after 5 seconds idle. Changing a login's attributes or memberships needs the installer or a
superuser, and the Manager's per-transaction prologue resets settings and role.

**L-3. Some object kinds are outside the connection check.** It does not cover large objects, or ownership of
operators, collations and other object kinds besides relations, functions and types. The verifier's provider checks
cover large objects (none reachable by a runtime login, `lo_compat_privileges` off), but they run before start-up, not
on each connection.

**L-4. Loopback is checked by host name.** The checks cannot tell whether a loopback port is forwarded or tunnelled to
another machine. No code comment states this; it follows from the checks. The launcher partly mitigates it: the
runtime credentials file records the cluster's system identifier, and the launcher refuses a cluster whose readable
identifier differs ([`database/v3/local.ts`](../database/v3/local.ts)).

**L-5. The launcher passes secrets in environment variables.** Each Next process receives its database URI (with
the login's password), and the Manager its signing secret, as environment variables, readable by anything that can
read that process's environment. The code supports `<NAME>_FILE` credential files kept out of `process.env`
([`src/cms/credential-files.ts`](../src/cms/credential-files.ts)), but the local launcher does not use them.

**L-6. No `Secure` cookie and no HSTS on loopback HTTP.** Both depend on HTTPS origins, which a local run does not have.
The cookie is still `HttpOnly` and `SameSite=Lax`, and unsafe requests need a trusted origin.

**L-7. The CSP allows inline styles**, and `'unsafe-eval'` under `next dev`, which is how `npm run dev` runs the
Manager. Scripts still need the per-request nonce.

**L-8. Plain-text development owner password.** The generated development owner password is stored as plain text in
the owner-only development settings file, where the developer reads it to sign in ([setup.md](setup.md)). It is never
printed.

**L-9. Approval and activation are not separated between people.** The schema has one user role. Two re-authenticated
sessions are required, but one owner can provide both.

**L-10. The signing secret is never rotated by the tooling.** Removing it signs every owner out at the next start. A
token signed with a leaked secret still needs a live session row to be accepted.

**L-11. Some revisions are read by the server.** Publish, restore, delete, collection moves, price activation and a
save that carries no revision (the first save after the form created the product) read the product's current revision
just before the write ([`src/server/modules/products/revision-read.ts`](../src/server/modules/products/revision-read.ts)).
The write is serialized against that revision, but this does not prove which version the owner saw.

**L-12. Per-process tracking of operations in flight.** A receipt lookup answers "pending" only for operations of the
same process; another Manager instance is not covered. The local setup runs one Manager.

**L-13. Re-publication races answer 503.** A rate change or rate source deactivation that races the re-publication of
a hidden product answers 503 "Writer unavailable" instead of 409; nothing changes
([concurrency-and-idempotency.md](concurrency-and-idempotency.md)).

**L-14. No legal tax rule.** The pricing engine takes the tax rate as an input and reports `legalTaxRule:
'unsupported'`. The valuation basis is a reference value, not a verified acquisition cost.

**L-15. Arabic is not reviewed.** No qualified reviewer has checked the Arabic interface text; the code marks it
provisional ([`docs/i18n/arabic-catalogue-status.md`](i18n/arabic-catalogue-status.md)). The status file also lists
text that stays in French, marked `lang="fr"`: the calculated-price statements (stored with the SHA-256 of their
French text) and text assembled from uncatalogued parts. It states that dates are formatted in French (`fr-FR`).

**L-16. Generated SQL and a hash-free ledger.** The profile's SQL files are generated by a tool that is not in the
repository; they can be read and verified but not regenerated here. The install ledger records no file hashes. The
verifier compares the committed files with the manifest hashes and the installed functions and views with their pins,
and the runtime logins' effective privileges with the contract.

**L-17. Next does not exit on a failed start-up hook.** With Next 16.4.5, `next start` keeps running when the
instrumentation hook throws and answers 500 to every request. It serves nothing, but the process stays up.

**L-18. Unused media gate.** The media storage authorization functions were written for a managed object store. They
are installed and verified, but no application code calls them; local media storage does not use them.

**L-19. One local installation per machine.** The development database container and volume have fixed names. A
second checkout with another data home would set that database's passwords to its own, and the first data home's
credentials would stop working until its setup runs again ([Setup → One database per machine](setup.md#one-database-per-machine)).
Nothing is deleted, but use one data home per machine.
