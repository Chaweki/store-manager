-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the session authority (the hold model), in place of V2's grant authority. Position 1 of the profile.
-- It works on PostgreSQL 17, locally and through a managed service's transaction pooler.
--
-- The hold is V2's grant without the issuer, the secret, the expiry and the cross-process transport: taken and
-- applied by the same login in one transaction. Its table keeps the V2 column names that the helpers and the product
-- definer files' column grants use, so the four helpers are V2's text with only the table name changed, and every
-- product definer is installed verbatim.
--
-- What the hold proves: that a live, active owner session exists, under the same row locks as V2. It does NOT prove
-- that the caller holds that session's cookie: a holder of the Manager database credential can take a hold (L-1, a
-- known limitation, never a protection).
-- Hold rows are kept: retention at least 400 days; nothing in the profile deletes them.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 1 of the profile).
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
    RAISE EXCEPTION 'V3 install: 01-session-authority.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql' THEN
    RAISE EXCEPTION 'V3 install: 01-session-authority.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;
CREATE ROLE djs_v3_authority NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_v3_authority;

-- The write gate: one row. Closed, every hold (product and runtime) is refused. It is an in-database layer only:
-- a restore brings back the row as it was in the backup.
CREATE TABLE public.djs_v3_write_gate (
  id integer PRIMARY KEY CHECK (id = 1),
  open boolean NOT NULL,
  changed_at timestamptz NOT NULL
);
INSERT INTO public.djs_v3_write_gate (id, open, changed_at) VALUES (1, true, pg_catalog.clock_timestamp());

-- The holds: one row per write transaction, written only by djs_v3_authority (through the hold function); the
-- product definers' owners may read it and set applied_at only (their V2 column grants, with the table renamed).
CREATE TABLE public.djs_v3_holds (
  hold_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  consumed_xact xid8 NOT NULL UNIQUE,
  audience text NOT NULL,
  operation_kind text NOT NULL,
  owner_id integer NOT NULL CHECK (owner_id > 0),
  session_id text NOT NULL CHECK (session_id ~ '^[A-Za-z0-9-]{8,64}$'),
  operation_id uuid NOT NULL,
  target_id integer CHECK (target_id > 0),
  expected_revision text CHECK (expected_revision ~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$'),
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^sql1:sha256:[0-9a-f]{64}$'),
  taken_at timestamptz NOT NULL,
  applied_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX djs_v3_holds_session_taken ON public.djs_v3_holds (session_id, taken_at);
CREATE INDEX djs_v3_holds_owner_taken ON public.djs_v3_holds (owner_id, taken_at);

-- Copied verbatim from V2's grant authority (000): djs_grant_refuse, djs_grant_kind, djs_grant_fingerprint.
CREATE FUNCTION public.djs_grant_refuse(p_code pg_catalog.text, p_reason pg_catalog.text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_code NOT IN ('DG001', 'DG002', 'DG007', 'DG008') OR p_reason IS NULL OR p_reason !~ '^[a-z]+(-[a-z]+)*$' OR pg_catalog.length(p_reason) > 64 THEN
    RAISE EXCEPTION 'grant-state-unreadable' USING ERRCODE = 'DG007';
  END IF;
  RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_reason;
END
$fn$;

CREATE FUNCTION public.djs_grant_kind(p_audience pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE p_audience
    WHEN 'product.saveDraft' THEN 'draft-save' WHEN 'product.publish' THEN 'publish' WHEN 'product.hide' THEN 'hide'
    WHEN 'product.deleteDraft' THEN 'delete' WHEN 'product.restoreVersion' THEN 'restore' WHEN 'product.moveToCollection' THEN 'collection-move'
    WHEN 'product.activateCalculatedPrice' THEN 'calculated-activation' WHEN 'product.operationReceipt' THEN 'operation-receipt'
    WHEN 'product.moveReceipt' THEN 'move-receipt' WHEN 'product.createDraft' THEN 'create' WHEN 'product.creationReceipt' THEN 'creation-receipt'
  END
$fn$;

CREATE FUNCTION public.djs_grant_fingerprint(p_kind pg_catalog.text, p_target pg_catalog.int4, p_expected_revision pg_catalog.text, p_request pg_catalog.jsonb) RETURNS pg_catalog.text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT 'sql1:sha256:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array('napi-09e', 1, p_kind, p_target, p_expected_revision, p_request)::pg_catalog.text, 'UTF8')), 'hex')
$fn$;

-- V2's grant authority's four helpers, with public.djs_v205_grants → public.djs_v3_holds only.
CREATE FUNCTION public.djs_grant_held(p_owner pg_catalog.int8, p_session pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.djs_v3_holds g WHERE g.owner_id = p_owner AND g.session_id = p_session AND g.revoked_at IS NULL
    AND g.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned())
$fn$;

CREATE FUNCTION public.djs_grant_applied(p_owner pg_catalog.int8, p_session pg_catalog.text, p_kind pg_catalog.text, p_operation pg_catalog.uuid,
  p_target pg_catalog.int4, p_expected_revision pg_catalog.text, p_fingerprint pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_count pg_catalog.int8;
BEGIN
  IF p_owner IS NULL OR p_kind IS NULL OR p_operation IS NULL OR p_fingerprint IS NULL
     OR (p_session IS NULL AND p_kind NOT IN ('create', 'creation-receipt')) THEN
    RETURN false;
  END IF;
  UPDATE public.djs_v3_holds g SET applied_at = pg_catalog.clock_timestamp()
  WHERE g.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned() AND g.applied_at IS NULL AND g.revoked_at IS NULL
    AND g.owner_id = p_owner AND (p_session IS NULL OR g.session_id = p_session) AND g.operation_kind = p_kind AND g.operation_id = p_operation
    AND g.target_id IS NOT DISTINCT FROM p_target AND g.expected_revision IS NOT DISTINCT FROM p_expected_revision AND g.request_fingerprint = p_fingerprint;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END
$fn$;

CREATE FUNCTION public.djs_grant_reads(p_owner pg_catalog.int8, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_target pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_kinds pg_catalog.text[]) RETURNS pg_catalog.bool
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.djs_v3_holds g WHERE g.owner_id = p_owner AND g.session_id = p_session AND g.revoked_at IS NULL
    AND g.operation_kind = ANY (p_kinds) AND g.operation_id = p_operation AND g.target_id = p_target AND g.expected_revision = p_expected_revision
    AND g.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned())
$fn$;

CREATE FUNCTION public.djs_grant_moved(p_owner pg_catalog.int8, p_session pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.djs_v3_holds g WHERE g.owner_id = p_owner AND g.session_id = p_session AND g.revoked_at IS NULL
    AND g.operation_kind = 'collection-move' AND g.applied_at IS NOT NULL AND g.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned())
$fn$;

-- The V3 hold. Audience: a V2 grant audience (product.createDraft, product.publish, …) or 'runtime' (collection,
-- pricing, upload, currency and settings writes: no binding, never accepted by a product definer).
CREATE FUNCTION public.djs_v3_authority_hold(p_owner pg_catalog.int4, p_session pg_catalog.text, p_audience pg_catalog.text, p_operation pg_catalog.uuid,
  p_target pg_catalog.int4, p_expected_revision pg_catalog.text, p_request pg_catalog.jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap interval := pg_catalog.current_setting('lock_timeout')::interval; v_kind pg_catalog.text; v_now pg_catalog.timestamptz;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' OR pg_catalog.current_setting('transaction_read_only') <> 'off' THEN
    PERFORM public.djs_grant_refuse('DG007', 'grant-serialization-missing');
  END IF;
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  -- One hold per transaction (V2: one grant per transaction).
  IF EXISTS (SELECT 1 FROM public.djs_v3_holds h WHERE h.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned()) THEN
    PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
  END IF;
  v_kind := CASE WHEN p_audience = 'runtime' THEN 'runtime' ELSE public.djs_grant_kind(p_audience) END;
  -- The shape rules of djs_grant_issue (000), unchanged, plus the runtime kind.
  IF v_kind IS NULL OR p_operation IS NULL OR p_operation::pg_catalog.text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_request IS NULL OR pg_catalog.jsonb_typeof(p_request) <> 'object'
     OR p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$'
     OR (v_kind IN ('draft-save', 'publish', 'hide', 'delete', 'restore', 'calculated-activation')
       AND (p_target IS NULL OR p_target <= 0 OR p_expected_revision IS NULL OR p_expected_revision !~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$'))
     OR (v_kind IN ('collection-move', 'move-receipt') AND (p_target IS NULL OR p_target <= 0 OR p_expected_revision IS NOT NULL))
     OR (v_kind IN ('create', 'operation-receipt', 'creation-receipt', 'runtime') AND (p_target IS NOT NULL OR p_expected_revision IS NOT NULL))
     OR (v_kind IN ('publish', 'hide', 'delete', 'operation-receipt', 'creation-receipt', 'runtime') AND p_request <> '{}'::pg_catalog.jsonb) THEN
    PERFORM public.djs_grant_refuse('DG001', 'grant-request-invalid');
  END IF;
  -- The authority locks, in the order gate → owner → session (000/040's fence → owner → session), all FOR SHARE.
  PERFORM 1 FROM public.djs_v3_write_gate g WHERE g.id = 1 AND g.open FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG007', 'grant-fenced');
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
  END IF;
  PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN
      PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
    END IF;
  END IF;
  -- The owner's hold lock, last (advisory 212, as 211 in djs_grant_issue): concurrent holds of one owner serialize,
  -- and each count below (a new READ COMMITTED snapshot) sees the holds committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(212, p_owner);
  v_now := pg_catalog.clock_timestamp();
  IF (SELECT pg_catalog.count(*) FROM public.djs_v3_holds h WHERE h.session_id = p_session AND h.taken_at > v_now - interval '60 seconds') >= 60
     OR (SELECT pg_catalog.count(*) FROM public.djs_v3_holds h WHERE h.owner_id = p_owner AND h.taken_at > v_now - interval '60 seconds') >= 300 THEN
    PERFORM public.djs_grant_refuse('DG008', 'grant-rate-limited');
  END IF;
  INSERT INTO public.djs_v3_holds (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, target_id, expected_revision, request_fingerprint, taken_at)
  VALUES (pg_catalog.pg_current_xact_id(), p_audience, v_kind, p_owner, p_session, p_operation, p_target, p_expected_revision,
    public.djs_grant_fingerprint(v_kind, p_target, p_expected_revision, p_request), v_now);
END
$fn$;

-- V2's runtime authority hold (040) without its generation argument: a 'runtime' hold for this owner and session. It
-- still returns true, as V2's did (src/server/auth/authority-hold.ts refuses anything but `held = true`). Unlike V2's,
-- which only locked rows: it records a hold, so it is the transaction's one hold (a second hold of any kind, product or
-- runtime, is refused DG002) and it counts toward the 60/session and 300/owner limits (DG008); it refuses with V2's
-- grant codes (DG001 invalid, DG002 refused, DG007 gate closed), not V2's runtime codes (DC001, DC002, DC008); a
-- session id need only match the grant pattern, not a UUID. The Manager's call sites map these grant codes.
CREATE FUNCTION public.djs_runtime_authority_hold(p_owner pg_catalog.int4, p_session pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  PERFORM public.djs_v3_authority_hold(p_owner, p_session, 'runtime', pg_catalog.gen_random_uuid(), NULL, NULL, '{}'::pg_catalog.jsonb);
  RETURN true;
END
$fn$;

-- Privileges. The hold's owner reads the gate, the owner and the session rows and locks them FOR SHARE (UPDATE on one
-- inert column each, as 001 grants djs_product_editor), and inserts holds; nobody else inserts or deletes them.
GRANT SELECT (id, open), UPDATE (changed_at) ON public.djs_v3_write_gate TO djs_v3_authority;
GRANT SELECT (id, role, active), UPDATE (updated_at) ON public.users TO djs_v3_authority;
GRANT SELECT (id, _parent_id, expires_at), UPDATE (_order) ON public.users_sessions TO djs_v3_authority;
GRANT SELECT (consumed_xact, owner_id, session_id, taken_at), INSERT (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, target_id,
  expected_revision, request_fingerprint, taken_at) ON public.djs_v3_holds TO djs_v3_authority;
REVOKE ALL ON FUNCTION public.djs_grant_refuse(text, text), public.djs_grant_kind(text), public.djs_grant_fingerprint(text, integer, text, jsonb),
  public.djs_grant_held(bigint, text), public.djs_grant_applied(bigint, text, text, uuid, integer, text, text), public.djs_grant_reads(bigint, text, uuid, integer, text, text[]),
  public.djs_grant_moved(bigint, text), public.djs_v3_authority_hold(integer, text, text, uuid, integer, text, jsonb), public.djs_runtime_authority_hold(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_grant_refuse(text, text), public.djs_grant_kind(text), public.djs_grant_fingerprint(text, integer, text, jsonb) TO djs_v3_authority;
GRANT CREATE ON SCHEMA public TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_authority_hold(integer, text, text, uuid, integer, text, jsonb) OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_runtime_authority_hold(integer, text) OWNER TO djs_v3_authority;
REVOKE CREATE ON SCHEMA public FROM djs_v3_authority;
GRANT EXECUTE ON FUNCTION public.djs_v3_authority_hold(integer, text, text, uuid, integer, text, jsonb), public.djs_runtime_authority_hold(integer, text) TO djs_v3_manager;
REVOKE ALL ON public.djs_v3_write_gate, public.djs_v3_holds FROM djs_v3_manager;
GRANT SELECT ON public.djs_v3_write_gate, public.djs_v3_holds TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (1, '01-session-authority.sql');
COMMIT;
