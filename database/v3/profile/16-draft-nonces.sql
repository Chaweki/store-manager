-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the Manager's single-use draft nonce, shared by every Manager instance. Position 16 of the profile.
--
-- Why. Draft creation and draft saves need a nonce the Manager issued for exactly that request (the one-time grant
-- rule: src/cms/manager-draft-nonce.ts): issued by one request, presented by the next. Kept in process memory, it fails
-- when the two requests reach different Manager instances or a restarted one, as they may on a serverless host. This
-- file keeps it in PostgreSQL with the same contract: 30 seconds, single use, bound to the owner's session, the exact
-- session cookie, the method, the path and the exact request bytes. It is anti-replay only: never a receipt or an
-- idempotency key (creation receipts and product revisions stay what they are).
--
-- What is stored. Only digests: the token's SHA-256 (the token itself stays in the browser and, transiently, in the
-- Manager process) and the binding digest the Manager computes as before (sha256 over the cookie's sha256, the method,
-- the path and the body). Never a cookie, a secret, a token or a body.
--
-- Who may do what. djs_v3_authority (the hold's role, which already reads and locks the owner and session rows) owns
-- the two functions; djs_v3_manager may only EXECUTE them. No runtime login, no API role and not PUBLIC holds any
-- privilege on the table. A holder of the Manager credential can call both functions for a live owner session, as it
-- can already take holds (L-1, a known limitation; not expanded).
--
-- Database time. issued_at and expires_at come from clock_timestamp(); a nonce is valid while expires_at is later than
-- clock_timestamp() at consumption.
--
-- Limits. Live nonces: 32 per session, 128 per owner, 1000 in the table; beyond, issuance is refused (DG008). Issuance
-- serializes on one transaction-scoped advisory lock (213, 0) so that the counts and the insert are one step for every
-- instance (a count followed by an unprotected insert could exceed them). Expired rows are removed under the same lock
-- before counting, so the table never holds more than 1000 rows; nothing removes a row whose expires_at is later than
-- clock_timestamp(), except its own consumption.
--
-- Files 00 to 15 are unchanged: an installed profile of 16 files is exactly the profile before this file; the verifier
-- names it as such. Upgrading such a database is this file (database/v3/install.ts upgradeV3Profile), applied by the
-- installer, which hands the functions to djs_v3_authority through a SET and INHERIT membership it grants itself here and
-- revokes before the end (a fresh install and an upgrade end with the same ADMIN-only membership).
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 16 of the profile).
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
    RAISE EXCEPTION 'V3 install: 16-draft-nonces.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql' THEN
    RAISE EXCEPTION 'V3 install: 16-draft-nonces.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

-- ALTER … OWNER TO needs SET on the new owner (PostgreSQL 16+), and granting EXECUTE afterwards needs the owner's
-- privileges (INHERIT): the membership createrole_self_grant gives the installer during an install. After a complete
-- install the installer's membership in djs_v3_authority is ADMIN only, so this file grants that membership itself and
-- revokes it below, in its own transaction.
GRANT djs_v3_authority TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;

CREATE TABLE public.djs_v3_draft_nonces (
  nonce_hash pg_catalog.text PRIMARY KEY CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  owner_id pg_catalog.int4 NOT NULL CHECK (owner_id > 0),
  session_id pg_catalog.text NOT NULL CHECK (session_id ~ '^[A-Za-z0-9-]{8,64}$'),
  binding pg_catalog.text NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
  issued_at pg_catalog.timestamptz NOT NULL,
  expires_at pg_catalog.timestamptz NOT NULL,
  CHECK (expires_at = issued_at + pg_catalog.make_interval(secs => 30))
);
CREATE INDEX djs_v3_draft_nonces_owner_session ON public.djs_v3_draft_nonces (owner_id, session_id);
CREATE INDEX djs_v3_draft_nonces_expires ON public.djs_v3_draft_nonces (expires_at);
REVOKE ALL ON public.djs_v3_draft_nonces FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON public.djs_v3_draft_nonces TO djs_v3_authority;

-- Issues a nonce for a live owner session: p_nonce_hash = sha256(token), p_binding = the Manager's binding digest (both
-- 64 lowercase hex). Refusals raise (nothing is written): DG001 invalid input, DG002 no live owner session, DG008 over a
-- limit.
CREATE FUNCTION public.djs_v3_nonce_issue(p_owner pg_catalog.int4, p_session pg_catalog.text, p_nonce_hash pg_catalog.text, p_binding pg_catalog.text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval; v_now pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR pg_catalog.length(p_session) > 64 OR p_session !~ '^[A-Za-z0-9-]{8,64}$'
     OR p_nonce_hash IS NULL OR pg_catalog.length(p_nonce_hash) <> 64 OR p_nonce_hash !~ '^[0-9a-f]{64}$'
     OR p_binding IS NULL OR pg_catalog.length(p_binding) <> 64 OR p_binding !~ '^[0-9a-f]{64}$' THEN
    PERFORM public.djs_grant_refuse('DG001', 'nonce-request-invalid');
  END IF;
  -- The live owner session, as the hold checks it (owner, then session, FOR SHARE): a sign-out waits for this
  -- transaction, or this one finds no session.
  PERFORM 1 FROM public.users u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG002', 'nonce-session-refused');
  END IF;
  PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG002', 'nonce-session-refused');
  END IF;
  -- Every issuance of the deployment, one at a time: the clean-up, the three counts and the insert are one step.
  PERFORM pg_catalog.pg_advisory_xact_lock(213, 0);
  v_now := pg_catalog.clock_timestamp();
  DELETE FROM public.djs_v3_draft_nonces n WHERE n.expires_at <= v_now;
  IF (SELECT pg_catalog.count(*) FROM public.djs_v3_draft_nonces n WHERE n.owner_id = p_owner AND n.session_id = p_session) >= 32
     OR (SELECT pg_catalog.count(*) FROM public.djs_v3_draft_nonces n WHERE n.owner_id = p_owner) >= 128
     OR (SELECT pg_catalog.count(*) FROM public.djs_v3_draft_nonces n) >= 1000 THEN
    PERFORM public.djs_grant_refuse('DG008', 'nonce-capacity');
  END IF;
  INSERT INTO public.djs_v3_draft_nonces (nonce_hash, owner_id, session_id, binding, issued_at, expires_at)
  VALUES (p_nonce_hash, p_owner, p_session, p_binding, v_now, v_now + pg_catalog.make_interval(secs => 30));
END
$fn$;

-- Consumes a presented nonce and says why it may or may not be used: 'valid', 'invalid' (unknown, already used or
-- malformed), 'expired', 'mismatch' (another owner, session, cookie, method, path or body) or 'session' (the caller's
-- owner session is no longer live). The presented nonce is removed first, whatever follows (single use, also on a
-- mismatch, as the process-local store did); nothing after the removal raises, so no refusal rolls it back. Called as
-- one statement in its own transaction: committed before the product operation starts.
CREATE FUNCTION public.djs_v3_nonce_consume(p_owner pg_catalog.int4, p_session pg_catalog.text, p_nonce_hash pg_catalog.text, p_binding pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_owner pg_catalog.int4; v_session pg_catalog.text; v_binding pg_catalog.text; v_expires pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_nonce_hash IS NULL OR pg_catalog.length(p_nonce_hash) <> 64 OR p_nonce_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;
  DELETE FROM public.djs_v3_draft_nonces n WHERE n.nonce_hash = p_nonce_hash
  RETURNING n.owner_id, n.session_id, n.binding, n.expires_at INTO v_owner, v_session, v_binding, v_expires;
  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;
  IF v_expires <= pg_catalog.clock_timestamp() THEN
    RETURN 'expired';
  END IF;
  IF p_owner IS NULL OR p_session IS NULL OR p_binding IS NULL OR v_owner <> p_owner OR v_session <> p_session OR v_binding <> p_binding THEN
    RETURN 'mismatch';
  END IF;
  -- The caller's owner session now, not only when the route checked it (owner, then session, FOR SHARE, as the hold).
  PERFORM 1 FROM public.users u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'session';
  END IF;
  PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'session';
  END IF;
  RETURN 'valid';
END
$fn$;

REVOKE ALL ON FUNCTION public.djs_v3_nonce_issue(integer, text, text, text), public.djs_v3_nonce_consume(integer, text, text, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_nonce_issue(integer, text, text, text) OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_nonce_consume(integer, text, text, text) OWNER TO djs_v3_authority;
REVOKE CREATE ON SCHEMA public FROM djs_v3_authority;
GRANT EXECUTE ON FUNCTION public.djs_v3_nonce_issue(integer, text, text, text), public.djs_v3_nonce_consume(integer, text, text, text) TO djs_v3_manager;
REVOKE djs_v3_authority FROM CURRENT_USER GRANTED BY CURRENT_USER;

-- Self-check before recording the file: the table is reachable by no runtime login and not by PUBLIC; the two functions
-- are djs_v3_authority's SECURITY DEFINER functions with the pinned search_path, executable by djs_v3_manager and not by
-- djs_v3_storefront or PUBLIC; the installer keeps no SET or INHERIT membership in djs_v3_authority from this file.
DO $check$
DECLARE problem pg_catalog.text;
BEGIN
  SELECT pg_catalog.string_agg(r.rolname || ' ' || p.privilege, ', ') INTO problem
  FROM (VALUES ('djs_v3_manager'), ('djs_v3_storefront'), ('public')) AS r(rolname)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
  WHERE pg_catalog.has_table_privilege(r.rolname, 'public.djs_v3_draft_nonces', p.privilege);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: privileges on public.djs_v3_draft_nonces: %', problem;
  END IF;
  SELECT pg_catalog.string_agg(f.oid::pg_catalog.regprocedure::pg_catalog.text, ', ') INTO problem
  FROM pg_catalog.pg_proc f
  WHERE f.oid IN ('public.djs_v3_nonce_issue(integer, text, text, text)'::pg_catalog.regprocedure, 'public.djs_v3_nonce_consume(integer, text, text, text)'::pg_catalog.regprocedure)
    AND (NOT f.prosecdef OR pg_catalog.pg_get_userbyid(f.proowner) <> 'djs_v3_authority'
      OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
      OR NOT pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE'));
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: the draft nonce functions are not as reviewed: %', problem;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles me ON me.rolname = current_user
             WHERE m.roleid = 'djs_v3_authority'::pg_catalog.regrole AND m.member = me.oid AND m.grantor = me.oid AND (m.set_option OR m.inherit_option)) THEN
    RAISE EXCEPTION 'V3 install: the installer kept a SET or INHERIT membership in djs_v3_authority';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (16, '16-draft-nonces.sql');
COMMIT;
