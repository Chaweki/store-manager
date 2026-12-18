-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- Native product writes through writer definer functions: they get their database rights from SECURITY DEFINER
-- functions executed by the trusted writer (the djs_create_bilingual_draft pattern), not from grants to the Manager
-- runtime.
--
-- Installation. V2 applied this file as a SUPERUSER database administrator (ALTER FUNCTION ... OWNER TO a NOLOGIN
-- role without schema CREATE needs it), on a marked disposable test database or on a database the operator
-- confirmed by name, after every Payload migration (20261113_180000_napi09c_revisions_receipts included) and after
-- the staged roles. Here the install guard below confirms the target, and each ALTER OWNER runs between a GRANT and a
-- REVOKE of schema CREATE. Never on a shared or developer database.
--
-- This file is the shared contract of the native product write files (the definer files that follow it):
-- 1. the NOLOGIN function owner djs_product_editor. It owns every product
--    mutation definer function and no other object. No role is a member of it,
--    it is a member of no role, and it gets no CREATE on the schema;
-- 2. guard helpers (`djs_editor_*`), run by those functions in the caller's
--    transaction: authority (owner and session boundary check), operation key,
--    existence and revision, fingerprint and receipt. They are SECURITY
--    INVOKER, owned by the administrator, and executable by djs_product_editor
--    only, so they run with the rights of the definer function that calls them;
-- 3. the owner-only receipt lookup, the one callable function in this file;
-- 4. djs_editor_verify(), the catalogue check each product write file runs last.
--
-- search_path. Every function here is `SET search_path = pg_catalog, pg_temp`.
-- With pg_catalog alone, PostgreSQL still searches the caller's temporary
-- schema FIRST for relation and type names, and the writer login may create
-- temporary objects (PUBLIC's TEMPORARY): a temporary domain named `text`
-- could run its CHECK function with the editor's rights. Listing pg_temp last
-- puts it after pg_catalog for every lookup. Relations are schema-qualified, and
-- so is every type outside pg_catalog (a Payload enum is `public.enum_…`): an
-- unqualified name that pg_catalog does not have falls through to pg_temp.
--
-- Order inside a guarded mutation, in the total lock order of every write (owner
-- → session → product advisory lock → operation key → product rows):
--   lock cap (5 s) → owner row FOR SHARE → session row FOR SHARE → 207209 →
--   receipt (replay or reuse) → existence → revision.
-- FOR SHARE holds off every revocation (user disabled or demoted, session
-- deleted or shortened) until this transaction ends, and a revocation that
-- committed first is seen: under READ COMMITTED the locked row is re-read and
-- no longer matches. Row locks need UPDATE on one column of each table:
-- djs_product_editor gets UPDATE on users.updated_at and users_sessions._order
-- only.
-- Rule for every product write file (deadlock freedom): while holding 207209, no function
-- takes a new lock stronger than KEY SHARE on a users or users_sessions row, and
-- no function ever updates either table. Re-taking FOR SHARE locks this
-- transaction already holds (a later begin) never waits. A mutation holds FOR SHARE on the owner while it
-- waits for 207209; a 207209 holder that wanted a stronger lock on the same
-- owner would deadlock with it.
--
-- One operation id per product. A receipt is keyed by (owner, operation id);
-- a multi-product mutation gives each product its own operation id, and begin
-- refuses an id already begun in this transaction.
--
-- One-time grants (V2's grant authority, 000; in V3 the hold of file 01). Every callable function here and in the
-- product write files runs only under a one-time grant the writer consumed first in the same transaction
-- (djs_grant_consume): djs_editor_authorize refuses an owner and session no grant of this transaction names, and
-- djs_editor_begin (and the receipt lookup) applies that grant to exactly its call: kind, operation id, product,
-- expected revision and fingerprint. The grant's owner and session come from the issuer, so the writer cannot act for
-- an owner by naming it. The grant authority (file 01) must be applied first.
--
-- Errors: fixed messages, custom SQLSTATE classes, no values:
--   DJ001 invalid input or intent          DJ005 product (or the named version) not found
--   DJ002 authority refused                DJ006 rule refusal; MESSAGE is a
--   DJ003 operation key reused                   reason code of the operation
--   DJ004 revision stale                   DJ007 state or contract unreadable
--   DJ008 outcome pending (lookup only)    55P03 lock wait past the 5 s cap
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 2 of the profile).
  -- The installer is the database's owner, a CREATEROLE login that is NOT a superuser (the `postgres` login of a
  -- managed PostgreSQL service, or its local equivalent); the target database is confirmed by name; the profile's
  -- files run in their manifest order, each exactly once (public.djs_v3_install_ledger).
  IF confirmed IS NULL OR confirmed <> pg_catalog.current_database() THEN
    RAISE EXCEPTION 'V3 install: set djs.v3_install_database to this database''s name to confirm the target';
  END IF;
  IF session_user <> current_user THEN
    RAISE EXCEPTION 'V3 install: run as the installer login itself, not through SET ROLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = current_user AND r.rolcreaterole AND NOT r.rolsuper) THEN
    RAISE EXCEPTION 'V3 install: the installer must have CREATEROLE and must not be a superuser';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.oid = d.datdba
                 WHERE d.datname = pg_catalog.current_database() AND r.rolname = current_user) THEN
    RAISE EXCEPTION 'V3 install: the installer must own the database';
  END IF;
  -- A non-superuser may hand an object only to a role it can SET ROLE to (PostgreSQL 16+): the installer's
  -- memberships in the roles it creates must carry SET and INHERIT while it installs. install.ts releases them after.
  IF self_grant !~ '\mset\M' OR self_grant !~ '\minherit\M' THEN
    RAISE EXCEPTION 'V3 install: createrole_self_grant must include set and inherit in this session';
  END IF;
  -- Every object the profile creates must start with no grant to another role: it revokes from PUBLIC only, and ALTER
  -- OWNER keeps existing grants. Default privileges of the installer (in this database, for public or for every
  -- schema) that grant anything to another role would hand the new tables and definers to it, as a managed PostgreSQL
  -- service's defaults may do for its API roles (anon, authenticated and service_role). The profile does not remove
  -- such defaults, so a target that has them is refused. (A default entry that only revokes keeps the installer as its
  -- sole grantee.)
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_default_acl d CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
             WHERE d.defaclrole = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)
               AND (d.defaclnamespace = 0 OR d.defaclnamespace = (SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'))
               AND a.grantee <> d.defaclrole) THEN
    RAISE EXCEPTION 'V3 install: the installer''s default privileges grant new objects in public to other roles (for example Supabase''s anon, authenticated, service_role); this profile does not lock them down yet';
  END IF;
  IF pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NULL THEN
    RAISE EXCEPTION 'V3 install: 02-001-product-editor.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql' THEN
    RAISE EXCEPTION 'V3 install: 02-001-product-editor.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE ROLE djs_product_editor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_product_editor;
-- Authority: read the owner and session rows, and lock them FOR SHARE (UPDATE on one inert column each).
GRANT SELECT (id, role, active), UPDATE (updated_at) ON public.users TO djs_product_editor;
GRANT SELECT (id, _parent_id, expires_at), UPDATE (_order) ON public.users_sessions TO djs_product_editor;
-- Revisions and receipts: revisions are advanced by the revision triggers (migration
-- 20261113_180000_napi09c_revisions_receipts, owner rights); the editor only reads them and writes receipts.
GRANT SELECT ON public.djs_product_revisions, public.djs_revision_epoch TO djs_product_editor;
GRANT SELECT, INSERT ON public.djs_product_operation_receipts TO djs_product_editor;
GRANT SELECT (id) ON public.jewelry_products TO djs_product_editor;
-- One-time grant: the hold this transaction consumed, read and applied; never inserted, consumed, revoked or
-- deleted, and never its secret digest.
GRANT SELECT (owner_id, session_id, operation_kind, operation_id, target_id, expected_revision, request_fingerprint, consumed_xact, applied_at, revoked_at),
  UPDATE (applied_at) ON public.djs_v3_holds TO djs_product_editor;
GRANT EXECUTE ON FUNCTION public.djs_grant_held(bigint, text), public.djs_grant_applied(bigint, text, text, uuid, integer, text, text),
  public.djs_grant_moved(bigint, text), public.djs_grant_reads(bigint, text, uuid, integer, text, text[]) TO djs_product_editor;
-- The staged profile grants the runtime SELECT on every table, receipts included. Receipts are owner-only: the
-- runtime keeps reading revisions and the epoch (an editor needs the current token), never receipts.
REVOKE ALL ON public.djs_product_operation_receipts FROM djs_v3_manager;
-- The writer's opt-in start-up checks this database's disposable marker as the writer login, on a marked test
-- database only: a hosted target has no marker table.
DO $marker$
BEGIN
  IF pg_catalog.to_regclass('public.djs_test_marker') IS NOT NULL THEN
    GRANT SELECT ON public.djs_test_marker TO djs_v3_manager;
  END IF;
END
$marker$;

-- Fixed refusals. Every message is a literal; no value reaches an error.
CREATE FUNCTION public.djs_editor_refuse(p_code text, p_reason text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_code NOT IN ('DJ001', 'DJ002', 'DJ003', 'DJ004', 'DJ005', 'DJ006', 'DJ007', 'DJ008') OR p_reason IS NULL OR p_reason !~ '^[a-z]+(-[a-z]+)*$' OR length(p_reason) > 64 THEN
    RAISE EXCEPTION 'mutation-state-unreadable' USING ERRCODE = 'DJ007';
  END IF;
  RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_reason;
END
$fn$;

-- The 5 s lock cap (unless a stricter one is set), READ COMMITTED and read-write: what 207209 serialization assumes.
CREATE FUNCTION public.djs_editor_prepare() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap interval := pg_catalog.current_setting('lock_timeout')::interval;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' OR pg_catalog.current_setting('transaction_read_only') <> 'off' THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-serialization-missing');
  END IF;
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
END
$fn$;

-- Boundary authority: an active owner and one of its live sessions, both locked FOR SHARE until the transaction ends.
-- Payload rewrites a user's session rows as DELETE then INSERT (login, refresh and logout on any device): a FOR SHARE
-- that waited on such a rewrite skips the deleted row and does not see the re-inserted one (statement snapshot). The
-- session statement is therefore run once more, with a new snapshot; a real logout or expiry is still refused.
-- One-time grant: first of all, this transaction consumed a grant naming this owner and session (a refused caller
-- never waits); consumption already holds both rows FOR SHARE, so the locks below never wait either.
CREATE FUNCTION public.djs_editor_authorize(p_owner integer, p_session text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$' THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  IF NOT public.djs_grant_held(p_owner, p_session) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN
      PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
    END IF;
  END IF;
END
$fn$;

-- The request fingerprint, computed in the database from the function's own canonical arguments.
-- `sql1:` never equals a TypeScript `v1:` fingerprint, so a key used by the TypeScript guard is refused, never replayed.
CREATE FUNCTION public.djs_editor_fingerprint(p_kind pg_catalog.text, p_product pg_catalog.int4, p_expected_revision pg_catalog.text, p_request pg_catalog.jsonb) RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT 'sql1:sha256:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array('napi-09e', 1, p_kind, p_product, p_expected_revision, p_request)::pg_catalog.text, 'UTF8')), 'hex')
$fn$;

-- The product's revision token `<epoch>.<counter>`, or NULL without a revision row or an epoch.
CREATE FUNCTION public.djs_editor_revision(p_product pg_catalog.int4) RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT e.epoch || '.' || r.revision::pg_catalog.text FROM public.djs_product_revisions r CROSS JOIN public.djs_revision_epoch e WHERE r.product_id = p_product
$fn$;

-- True when this backend holds the one-argument advisory lock 207209 exclusively (classid 0, objid 207209, objsubid 1).
CREATE FUNCTION public.djs_editor_serialized() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_catalog.pg_backend_pid()
    AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
    AND l.classid = 0 AND l.objid = 207209 AND l.objsubid = 1 AND l.mode = 'ExclusiveLock' AND l.granted)
$fn$;

-- The begin marker of an operation id in this transaction: the two-key advisory lock (209, hashtext(id)), held by this
-- backend. Taken by begin, required by complete. It binds complete to a begin of the same key in the same transaction,
-- and lets begin refuse a key begun twice (a hash collision only refuses or serializes, never admits). The marker is
-- keyed by hashtext(id) only and any role can take the same advisory key, so a product write runs begin and complete
-- in one definer call: the guarantee holds only when begin ran in that call.
CREATE FUNCTION public.djs_editor_begun(p_operation pg_catalog.uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks l WHERE l.locktype = 'advisory' AND l.pid = pg_catalog.pg_backend_pid()
    AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
    AND l.classid = 209 AND l.objid = pg_catalog.hashtext(p_operation::pg_catalog.text)::pg_catalog.oid AND l.objsubid = 2 AND l.granted)
$fn$;

-- Begin (revision check and receipt), for one product of a mutation, before any write of that mutation. Kinds: the
-- product write files' operations, and 'calculated-activation' (11-070-calculated-activation.sql).
-- `replay`: the key committed before with this kind, product and fingerprint; the stored outcome is returned and the
-- caller writes nothing. Otherwise `revision` is the current token (equal to the expected one) for `complete`.
-- One-time grant: after the authority, before 207209, the transaction's grant is applied to exactly this call. A
-- collection move's members accept the grant the move function applied to its envelope (their ids derive from it,
-- 020).
CREATE FUNCTION public.djs_editor_begin(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_kind pg_catalog.text,
  p_product pg_catalog.int4, p_expected_revision pg_catalog.text, p_fingerprint pg_catalog.text,
  OUT replay pg_catalog.bool, OUT revision pg_catalog.text, OUT result_updated_at pg_catalog.timestamptz, OUT product_deleted pg_catalog.bool)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE stored public.djs_product_operation_receipts%ROWTYPE; current_token pg_catalog.text;
BEGIN
  IF p_operation IS NULL OR p_kind IS NULL OR p_kind NOT IN ('draft-save', 'publish', 'hide', 'delete', 'restore', 'collection-move', 'calculated-activation')
     OR p_product IS NULL OR p_product <= 0 OR p_fingerprint IS NULL OR p_fingerprint !~ '^sql1:sha256:[0-9a-f]{64}$'
     OR p_expected_revision IS NULL OR p_expected_revision !~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$' THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- One begin per operation id and transaction (one id per product).
  IF public.djs_editor_begun(p_operation) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  IF p_kind = 'collection-move' THEN
    IF NOT public.djs_grant_moved(p_owner, p_session) THEN
      PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
    END IF;
  ELSIF NOT public.djs_grant_applied(p_owner, p_session, p_kind, p_operation, p_product, p_expected_revision, p_fingerprint) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  PERFORM pg_catalog.pg_advisory_xact_lock(209, pg_catalog.hashtext(p_operation::pg_catalog.text));
  SELECT * INTO stored FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation;
  IF FOUND THEN
    IF stored.operation_kind <> p_kind OR stored.product_id <> p_product OR stored.request_fingerprint <> p_fingerprint THEN
      PERFORM public.djs_editor_refuse('DJ003', 'mutation-key-reused');
    END IF;
    replay := true; revision := stored.result_revision; result_updated_at := stored.result_updated_at; product_deleted := stored.product_deleted;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p.id = p_product) THEN
    PERFORM public.djs_editor_refuse('DJ005', 'mutation-product-not-found');
  END IF;
  current_token := public.djs_editor_revision(p_product);
  IF current_token IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF current_token <> p_expected_revision THEN
    PERFORM public.djs_editor_refuse('DJ004', 'mutation-revision-stale');
  END IF;
  replay := false; revision := current_token; result_updated_at := NULL; product_deleted := NULL;
END
$fn$;

-- Complete (revision check and receipt), after the mutation's last write for this product, same transaction, once per
-- begin that answered 'proceed'. `p_before` is begin's revision. `p_updated_at` NULL with `p_deleted` false is "wrote
-- nothing for this product": the revision must be unchanged. Any other write must have advanced it (same epoch, higher
-- counter); a delete must have removed the product. Pass the value the mutation wrote (or read it back): the receipt
-- column is timestamptz(3), and the stored, rounded value is what begin replays.
CREATE FUNCTION public.djs_editor_complete(p_owner pg_catalog.int4, p_operation pg_catalog.uuid, p_kind pg_catalog.text, p_product pg_catalog.int4,
  p_fingerprint pg_catalog.text, p_before pg_catalog.text, p_updated_at pg_catalog.timestamptz, p_deleted pg_catalog.bool,
  OUT revision pg_catalog.text, OUT result_updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE exists_now pg_catalog.bool; current_token pg_catalog.text; before_epoch pg_catalog.text; before_counter pg_catalog.int8; now_counter pg_catalog.int8;
BEGIN
  IF p_deleted IS NULL OR p_before IS NULL OR p_before !~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$' OR p_operation IS NULL
     OR NOT public.djs_editor_serialized() OR NOT public.djs_editor_begun(p_operation) THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  exists_now := EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p.id = p_product);
  current_token := public.djs_editor_revision(p_product);
  before_epoch := pg_catalog.split_part(p_before, '.', 1);
  before_counter := pg_catalog.split_part(p_before, '.', 2)::pg_catalog.int8;
  IF p_deleted THEN
    IF exists_now THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    revision := NULL;
  ELSIF p_updated_at IS NULL THEN
    IF NOT exists_now OR current_token IS DISTINCT FROM p_before THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    revision := current_token;
  ELSE
    IF NOT exists_now OR current_token IS NULL OR pg_catalog.split_part(current_token, '.', 1) <> before_epoch THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    now_counter := pg_catalog.split_part(current_token, '.', 2)::pg_catalog.int8;
    IF now_counter <= before_counter THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    revision := current_token;
  END IF;
  BEGIN
    INSERT INTO public.djs_product_operation_receipts AS r (owner_id, operation_id, operation_kind, product_id, request_fingerprint, result_revision, result_updated_at, product_deleted)
    VALUES (p_owner, p_operation, p_kind, p_product, p_fingerprint, revision, p_updated_at, p_deleted)
    RETURNING r.result_updated_at INTO result_updated_at;
  EXCEPTION WHEN unique_violation THEN
    -- Only a writer that skipped 207209, or a second complete of one begin, meets the key; this transaction is rolled back.
    PERFORM public.djs_editor_refuse('DJ003', 'mutation-key-reused');
  END;
END
$fn$;

-- Owner-only receipt lookup: authority first (a refused caller never waits), then a shared 207209, which waits for
-- every product writer holding it, then the read. No row: not committed as of now (never arrived, refused, rolled back,
-- or not yet past its own wait for 207209). The writer answers 'operation-outcome-pending' while it still has a request
-- with this key in flight; absent is final only once the original request ended. A writer still holding 207209 past the
-- cap: DJ008, still unknown. Only under a lookup grant ('product.operationReceipt') for this operation id, applied
-- once; a mutation grant does not open it.
CREATE FUNCTION public.djs_product_operation_receipt(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid)
RETURNS TABLE(operation_kind pg_catalog.text, product_id pg_catalog.int4, result_revision pg_catalog.text, result_updated_at pg_catalog.timestamptz, product_deleted pg_catalog.bool)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_operation IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  IF NOT public.djs_grant_applied(p_owner, p_session, 'operation-receipt', p_operation, NULL, NULL,
       public.djs_editor_fingerprint('operation-receipt', NULL, NULL, '{}'::pg_catalog.jsonb)) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(207209);
  EXCEPTION WHEN lock_not_available THEN
    PERFORM public.djs_editor_refuse('DJ008', 'operation-outcome-pending');
  END;
  RETURN QUERY SELECT r.operation_kind, r.product_id, r.result_revision, r.result_updated_at, r.product_deleted
    FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation;
END
$fn$;

-- V2's catalogue check (this profile does not install it), run last by this file and by every product write file.
-- Invoker rights; executable by nobody but its owner.
-- - djs_product_editor: NOLOGIN, no superuser, bypass or role attributes; no role is a member of it and it is a member
--   of no role; it owns functions only (no relation, type or schema); no CREATE on the schema; on users and
--   users_sessions no table-level write and no column write beyond the two inert lock columns; no write on revisions or
--   the epoch, receipts INSERT only; no INSERT on jewelry_products and no use of its id sequence (no creation path);
-- - every function it owns, in any schema: SECURITY DEFINER, `search_path=pg_catalog, pg_temp` only, not executable by
--   PUBLIC, executable by djs_v205_writer and by no other non-superuser role;
-- - every `djs_editor_*` function: invoker rights, administrator-owned, the same search_path, executable by the editor
--   and its owner only;
-- - djs_v205_writer: no CREATEROLE, no direct write and no read on receipts, revisions or the epoch;
-- - djs_v205_runtime (when it exists): no access to receipts, and no editor function.


REVOKE ALL ON FUNCTION public.djs_editor_refuse(text, text), public.djs_editor_prepare(), public.djs_editor_authorize(integer, text),
  public.djs_editor_fingerprint(text, integer, text, jsonb), public.djs_editor_revision(integer), public.djs_editor_serialized(), public.djs_editor_begun(uuid),
  public.djs_editor_begin(integer, text, uuid, text, integer, text, text),
  public.djs_editor_complete(integer, uuid, text, integer, text, text, timestamptz, boolean),
  public.djs_product_operation_receipt(integer, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_editor_refuse(text, text), public.djs_editor_prepare(), public.djs_editor_authorize(integer, text),
  public.djs_editor_fingerprint(text, integer, text, jsonb), public.djs_editor_revision(integer), public.djs_editor_serialized(), public.djs_editor_begun(uuid),
  public.djs_editor_begin(integer, text, uuid, text, integer, text, text),
  public.djs_editor_complete(integer, uuid, text, integer, text, text, timestamptz, boolean) TO djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_operation_receipt(integer, text, uuid) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT EXECUTE ON FUNCTION public.djs_product_operation_receipt(integer, text, uuid) TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (2, '02-001-product-editor.sql');
COMMIT;
