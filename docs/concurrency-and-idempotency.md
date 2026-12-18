# Concurrency and idempotency

The Manager assumes that two tabs, two sessions or a retried request can reach the same product at the same time, and
that a response can be lost after the database committed. Every product write therefore carries the revision the
editor last saw and an operation id. The database serializes product writes on one advisory lock, refuses a stale
revision, and keeps a receipt per operation so that a retry with the same id replays the first outcome instead of
writing twice. Single-use nonces stop a captured request from being replayed in the browser path. The calculated-price
chain locks every row its price depends on in one fixed order, so a concurrent rate or rule change either waits or
makes the price write fail as stale. Each property below names the tests that exercise it.

## Revisions and autosave conflicts

Each product has a revision token `<epoch>.<counter>`. The counter lives in `djs_product_revisions` and grows by one
for each statement that touches one of the six product-state tables (the main row, its locales and images, the
versions and their locales and images), through AFTER statement triggers. The epoch is a random 128-bit value created
when the migration runs, so a token from before a rollback and re-run never matches again.

The editor ([`src/components/manager/autosave.ts`](../src/components/manager/autosave.ts),
[`src/components/manager/ProductEditor.tsx`](../src/components/manager/ProductEditor.tsx)):

- saves 1.5 seconds after the last change (`AUTOSAVE_DELAY_MS`), one save at a time, only when every field is valid,
  online, and no conflict, unconfirmed save, upload or discard is pending;
- sends a new operation id (`crypto.randomUUID()`) and the revision it loaded with each save, and stores the revision
  that each successful save returns;
- treats a lost or unreadable answer as unconfirmed, never as saved. It resends that exact request (same operation
  id, fields and revision) after 3 seconds, up to 3 times (`AUTOSAVE_RETRY_DELAY_MS`, `AUTOSAVE_RETRY_LIMIT`). Because
  the id and the revision are unchanged, a resend can only replay the first outcome or be refused.

When another tab or window saved first, the server answers 409 and the editor:

- shows the status "Changed elsewhere · saving paused" and a warning titled "This piece was changed elsewhere";
- explains that autosave is paused and the input stays in the form;
- offers "Reload the latest version" (which discards the unsaved input) and "Open the latest version in a new tab".

The interface strings are written in French in the source (for example `Ce bijou a été modifié ailleurs`); the English
texts come from the translation catalogue. Nothing is saved until the owner chooses.

## Draft nonces

Product creation and product saves use a single-use nonce
([`src/cms/manager-draft-nonce.ts`](../src/cms/manager-draft-nonce.ts),
[`16-draft-nonces.sql`](../database/v3/profile/16-draft-nonces.sql)):

1. The browser serializes the multipart body once, sends it with `x-djs-nonce-issue: 1`, and receives a nonce.
2. It sends the same bytes with `x-djs-nonce: <nonce>`.

The table `djs_v3_draft_nonces` stores digests only: the SHA-256 of the nonce, and a binding digest over the session
cookie's hash, the method, the path and the body. A nonce lives 30 seconds on the database clock. Issuance locks the
owner and session rows `FOR SHARE`, takes an advisory lock, deletes expired rows, and enforces limits of 32 live nonces
per session, 128 per owner and 1000 in the table (`DG008`). Consumption deletes the row first, so a nonce is used once
even when the binding does not match, and answers `valid`, `invalid`, `expired`, `mismatch` or `session`. It is
committed on its own before the operation runs; a refused operation does not restore it.

A nonce is anti-replay protection for the browser path. It is not an idempotency key and not a receipt: retries are
handled by the operation id. The four pricing reference writes use a JSON variant of the same mechanism
([`src/cms/manager-json-nonce.ts`](../src/cms/manager-json-nonce.ts)).

## Locks and holds

A product write runs in one `READ COMMITTED` transaction on one connection
([`src/writer/v3-operations.ts`](../src/writer/v3-operations.ts)), in this order:

| Step | Lock | What it serializes |
|---|---|---|
| hold | write gate row `FOR SHARE` | closing the gate waits for writes in progress |
| hold | `users` row `FOR SHARE` | a deactivation waits, or wins and the write is refused |
| hold | `users_sessions` row `FOR SHARE` | a sign-out waits, or wins and the write is refused |
| hold | advisory lock `(212, owner)` | the owner's holds, so the rate limit counts are exact |
| definer | owner and session rows `FOR SHARE` again | (already held) |
| definer | advisory lock `207209` | every product-state write in the database |
| definer | advisory lock `(209, hash of the operation id)` | requests that share an operation id |
| definer | receipt lookup, then existence, then revision check | |

The order is total for product writes: owner, session, advisory lock 207209, operation, product rows. While holding
207209, no function takes a lock stronger than `KEY SHARE` on a `users` or `users_sessions` row, so a sign-out cannot
deadlock with a write ([`02-001-product-editor.sql`](../database/v3/profile/02-001-product-editor.sql)). Statement
triggers take 207209 on every product-state table, so a write that bypasses the definers is serialized too. Every lock
wait is capped at 5 seconds and then fails (`55P03`); the route answers 503 and nothing is written.

Sessions follow the same pattern ([`src/server/auth/sessions.ts`](../src/server/auth/sessions.ts)): every session
operation locks the owner row first, then session rows. Sign-in inserts its own session row and sign-out deletes its
own; no operation rewrites another session's row. A revocation committed before a write's lock is seen by that write;
a write authorized first may commit before the revocation.

## Idempotency: receipts and replays

`djs_product_operation_receipts` holds one row per `(owner_id, operation_id)`, written in the same transaction as the
change. It stores the operation kind, the product, a request fingerprint (`sql1:sha256:…`) and the outcome (resulting
revision, timestamp, deleted flag), not the request body. When a request arrives:

| Situation | Result |
|---|---|
| no receipt | the revision is checked; a stale one is refused (`DJ004`, HTTP 409) |
| receipt with the same kind, product and fingerprint | replay: the stored outcome is returned, nothing is written |
| receipt with another kind, product or fingerprint | refused as a reused key (`DJ003`, HTTP 409) |

The receipt is looked up before the revision check, so a resend after a successful but unconfirmed save replays even
though the revision has moved on.

The COMMIT is checked. When its outcome is unknown, the answer is 503 "outcome unknown", never a success. Within one
Manager process, a receipt lookup for an operation still in flight answers "pending", not "not found"; this tracker is
per process ([`src/writer/product-operations.ts`](../src/writer/product-operations.ts)). Product creation has its own
receipt table (`djs_creation_receipts`) and lookup.

The activation route creates a new operation id for each request, so a browser retry of an activation is a new
operation. The database still allows one activation per session.

## Pricing guard locks

The calculated-price tables are written by plain `INSERT` statements of the Manager's login, checked by guard triggers.
A row lock needs `UPDATE` privilege, which that login lacks on products and the store currency, so the locks go
through definers ([`src/cms/pricing-row-hold.ts`](../src/cms/pricing-row-hold.ts)):

- `djs_runtime_pricing_hold` locks the product (`FOR KEY SHARE` for drafts and reviews, `FOR SHARE` for approvals,
  so a publication, hide or price edit waits) and the store-currency row `FOR SHARE`. A migration rewrote three guard
  functions to take these locks through it.
- For engine v2 rows, `djs_r29_pricing_hold` ([`19-r29-multi-currency.sql`](../database/v3/profile/19-r29-multi-currency.sql))
  locks, in order: the product, the store-currency row, the active store-rules revision, the gold quote, and in
  converted mode the rate source and the rate entry. The services call it before they read those rows, and the guards
  of engine v2 rows call it again (a lock already held does not wait); a guard refuses the row
  (`r29-pricing-hold-missing`) when the writing role cannot execute it. The guard then locks the draft, the reviews and
  the approval.

The reference writers lock in their own order. `djs_r29_rate_set` locks the rate source `FOR SHARE` and the current
rate entry `FOR UPDATE`, checks the expected head (`DR004` on a mismatch), marks it superseded and inserts the next
revision. A price write that wants the same rate entry `FOR SHARE` waits. When the rate change commits first, the price
write re-reads the row under `READ COMMITTED`, sees it superseded and fails as stale. When the price write holds the rate
first, the rate change waits.

The sequence below is the test "approval against a rate supersession in the opposite lock order: one waits, no
deadlock (40P01 fails the test)" in [`tests/integration/pricing-chain.test.ts`](../tests/integration/pricing-chain.test.ts).

```mermaid
sequenceDiagram
  autonumber
  participant A as Transaction A (rate change)
  participant D as PostgreSQL
  participant B as Transaction B (approval)
  A->>D: BEGIN; djs_v3_authority_hold(..., 'pricing.setExchangeRate', ...)
  A->>D: djs_r29_rate_set: rate source FOR SHARE, rate entry FOR UPDATE
  A->>D: UPDATE superseded_at; INSERT next revision (uncommitted)
  B->>D: BEGIN; INSERT INTO calculated_price_approvals
  D->>D: approval guard checks the bindings under the pricing locks
  D-->>B: B waits (A holds the rate entry)
  A->>D: COMMIT
  D-->>B: ERROR 23514 djs_calc_approval_rate_changed
  B->>D: ROLLBACK
```

The activation has the same protection. In
[`tests/integration/multi-currency-services.test.ts`](../tests/integration/multi-currency-services.test.ts), a second
owner's rate change (or rate source deactivation) is injected after the application's checks and just before the
activation definer runs. The definer refuses with 409 `activation-rate-changed` (or `activation-profile-changed`), the
service reports `rate_changed` (or `profile_changed`), and no activation is written.

## Tests that prove each property

| Property | Test |
|---|---|
| a conflicting save is refused, the conflict is shown, input stays, no new version | [`e2e/v3/24-product-conflict.spec.ts`](../e2e/v3/24-product-conflict.spec.ts) |
| one of two concurrent saves (or publications) of one revision wins, the other is stale | [`tests/integration/v3-products.test.ts`](../tests/integration/v3-products.test.ts) "lets one of two concurrent saves of the same revision win…" |
| a save replays on retry; stale revision and reused key are refused | `v3-products.test.ts` "saves a draft: … a retry replays it", "refuses a stale revision, a reused key…" |
| an unconfirmed COMMIT is never a success, and the same request then commits once | `v3-products.test.ts` "answers a COMMIT that fails after the mutation as unconfirmed…" |
| a creation retried while in flight waits and replays, with no duplicate | `v3-products.test.ts` "the same creation retried while the first is in flight waits…" |
| a nonce is valid once under concurrency | [`tests/integration/v3-nonce.test.ts`](../tests/integration/v3-nonce.test.ts) "concurrent consumption of one nonce on eight connections: exactly one « valid », seven « invalid »" |
| nonce limits hold under concurrency | `v3-nonce.test.ts` "concurrent issuance cannot exceed the limits…" |
| a consumed nonce is not restored by a refused operation; the operation id replays once | `v3-nonce.test.ts` "consumption is committed before the operation…" |
| hold rate limits are exact under concurrency | [`tests/integration/v3-profile.test.ts`](../tests/integration/v3-profile.test.ts) "exact write limits under concurrency, 60 per session and 300 per owner per 60 s…" |
| one of two concurrent activations wins; an activation replay writes nothing more | [`tests/integration/v3-workflows.test.ts`](../tests/integration/v3-workflows.test.ts) |
| a failed activation leaves no activation, receipt or hold | `v3-workflows.test.ts` "rolls an activation back when it fails before COMMIT…" |
| rate change against approval: one waits, no deadlock | `pricing-chain.test.ts` (diagram above) |
| draft against rate change, in both orders | `multi-currency-services.test.ts` "lock order · A's draft holds the rate…", "lock order · B's supersession uncommitted…" |
| rate change or rate source deactivation during an activation | `multi-currency-services.test.ts` "race · activation: …" |

One behaviour is recorded as known in `multi-currency-services.test.ts`: when a rate change or a rate source
deactivation races the re-publication of a hidden product, the answer is 503 "Writer unavailable" rather than 409,
because the lifecycle refusal mapping in `05-010-lifecycle.sql` does not map those constraints. The test checks that
the product state is unchanged.
