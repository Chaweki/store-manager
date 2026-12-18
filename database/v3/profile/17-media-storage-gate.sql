-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the database side of the private media bucket's authorization. Position 17 of the profile. One private
-- storage bucket with separate restricted identities: two dedicated Auth identities (the Manager's and the
-- storefront's), and narrowly scoped storage authorization functions in a non-exposed schema, added by this file.
--
-- Why. The managed storage service (Supabase Storage) decides each request with row level security on storage.objects,
-- evaluated as the API role `authenticated` with the request's verified JWT claims in `request.jwt.claims`. The Manager
-- and the storefront each sign in as their own dedicated Auth identity. A role alone (every Auth user is
-- `authenticated`) and user metadata (editable by the user) are never enough: storage access is decided here, by the
-- JWT subject mapped to an enabled row of this file's table, so that disabling a row withdraws access at the next
-- request, even from a token that is still valid.
--
-- What this file creates (no grant to an API role: that is the storage service's own provisioning, run explicitly by
-- the operator and not part of this repository; this file is portable and installs on any PostgreSQL 16 or 17):
-- - schema djs_storage, owned by the installer; not an exposed Data API schema (the service exposes public and
--   graphql_public);
-- - role djs_v3_media_gate: NOLOGIN, no attribute, a member of nothing. It owns the two functions below and holds exactly
--   USAGE on djs_storage, SELECT on djs_storage.media_identities and SELECT on the one column `filename` of the storefront's
--   public media view (14-storefront-confidentiality*.sql): nothing of a session, a price, a draft nonce or a base table;
-- - djs_storage.media_identities: one row per storage identity (the Auth user's id, its kind, when it was disabled). Row
--   level security is enabled; its one policy lets djs_v3_media_gate read it. The installer owns it and maintains its rows
--   (provisioning, disabling). No runtime login, API role or PUBLIC holds any privilege on it;
-- - djs_storage.manager_may_access() and djs_storage.storefront_may_read(name): SECURITY DEFINER functions of
--   djs_v3_media_gate with the pinned search_path, each answering one boolean and nothing else. The caller must be in a
--   request as `authenticated` (the `role` setting) with valid JWT claims whose role is `authenticated` and whose subject is
--   a UUID (and equals the legacy `request.jwt.claim.sub` when that is set); the subject must be the enabled identity of
--   the kind asked for. The storefront's function then answers whether the storefront's public media view exposes that
--   file name now (a published product's owned primary photo, its first stored row); for any other caller it answers false
--   without reading the view, so it is no oracle of file names. No dynamic SQL; every name qualified.
--
-- Files 00 to 16 are unchanged: an installed profile of 17 files is exactly the profile before this file; the verifier names
-- it as such. Upgrading such a database is this file (database/v3/install.ts upgradeV3Profile), applied by the installer;
-- the installer's SET and INHERIT membership in the new role (createrole_self_grant) is released by install.ts afterwards,
-- as after a complete install.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 17 of the profile).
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
    RAISE EXCEPTION 'V3 install: 17-media-storage-gate.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql' THEN
    RAISE EXCEPTION 'V3 install: 17-media-storage-gate.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

DO $pre$
BEGIN
  -- Roles are cluster-wide: this file's role must be new, as every role of the profile.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'djs_v3_media_gate') THEN
    RAISE EXCEPTION 'V3 install: the role djs_v3_media_gate already exists in this cluster (roles are cluster-wide; install on a fresh cluster)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname = 'djs_storage') THEN
    RAISE EXCEPTION 'V3 install: schema djs_storage already exists in this database';
  END IF;
END
$pre$;

CREATE ROLE djs_v3_media_gate NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA djs_storage;
REVOKE ALL ON SCHEMA djs_storage FROM PUBLIC;
GRANT USAGE ON SCHEMA djs_storage TO djs_v3_media_gate;

CREATE TABLE djs_storage.media_identities (
  subject pg_catalog.uuid PRIMARY KEY,
  kind pg_catalog.text NOT NULL CHECK (kind IN ('manager', 'storefront')),
  created_at pg_catalog.timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  disabled_at pg_catalog.timestamptz,
  CHECK (disabled_at IS NULL OR disabled_at >= created_at)
);
-- One enabled identity per kind: a replacement is mapped after its predecessor is disabled.
CREATE UNIQUE INDEX media_identities_one_enabled_per_kind ON djs_storage.media_identities (kind) WHERE disabled_at IS NULL;
REVOKE ALL ON djs_storage.media_identities FROM PUBLIC;
ALTER TABLE djs_storage.media_identities ENABLE ROW LEVEL SECURITY;
CREATE POLICY media_identities_gate_read ON djs_storage.media_identities FOR SELECT TO djs_v3_media_gate USING (true);
GRANT SELECT ON djs_storage.media_identities TO djs_v3_media_gate;
GRANT SELECT (filename) ON public.djs_v3_storefront_media TO djs_v3_media_gate;

-- True only for the enabled Manager storage identity, in a Storage request as `authenticated`.
CREATE FUNCTION djs_storage.manager_may_access() RETURNS pg_catalog.bool
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_claims pg_catalog.text := pg_catalog.current_setting('request.jwt.claims', true);
  v_legacy pg_catalog.text := pg_catalog.current_setting('request.jwt.claim.sub', true);
  v_json pg_catalog.jsonb;
  v_subject pg_catalog.text;
BEGIN
  IF pg_catalog.current_setting('role', true) IS DISTINCT FROM 'authenticated' OR v_claims IS NULL OR v_claims = ''
     OR pg_catalog.length(v_claims) > 8192 OR NOT pg_catalog.pg_input_is_valid(v_claims, 'jsonb') THEN
    RETURN false;
  END IF;
  v_json := v_claims::pg_catalog.jsonb;
  IF pg_catalog.jsonb_typeof(v_json) IS DISTINCT FROM 'object' OR (v_json OPERATOR(pg_catalog.->>) 'role') IS DISTINCT FROM 'authenticated' THEN
    RETURN false;
  END IF;
  v_subject := v_json OPERATOR(pg_catalog.->>) 'sub';
  IF v_subject IS NULL OR v_subject !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR (v_legacy IS NOT NULL AND v_legacy <> '' AND v_legacy <> v_subject) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM djs_storage.media_identities i
                 WHERE i.subject = v_subject::pg_catalog.uuid AND i.kind = 'manager' AND i.disabled_at IS NULL);
END
$fn$;

-- True only for the enabled storefront storage identity, in a Storage request as `authenticated`, and a file name the
-- storefront's public media view exposes now. The identity is checked first: any other caller is answered false without
-- the view being read.
CREATE FUNCTION djs_storage.storefront_may_read(p_name pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_claims pg_catalog.text := pg_catalog.current_setting('request.jwt.claims', true);
  v_legacy pg_catalog.text := pg_catalog.current_setting('request.jwt.claim.sub', true);
  v_json pg_catalog.jsonb;
  v_subject pg_catalog.text;
BEGIN
  IF pg_catalog.current_setting('role', true) IS DISTINCT FROM 'authenticated' OR v_claims IS NULL OR v_claims = ''
     OR pg_catalog.length(v_claims) > 8192 OR NOT pg_catalog.pg_input_is_valid(v_claims, 'jsonb') THEN
    RETURN false;
  END IF;
  v_json := v_claims::pg_catalog.jsonb;
  IF pg_catalog.jsonb_typeof(v_json) IS DISTINCT FROM 'object' OR (v_json OPERATOR(pg_catalog.->>) 'role') IS DISTINCT FROM 'authenticated' THEN
    RETURN false;
  END IF;
  v_subject := v_json OPERATOR(pg_catalog.->>) 'sub';
  IF v_subject IS NULL OR v_subject !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR (v_legacy IS NOT NULL AND v_legacy <> '' AND v_legacy <> v_subject) THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM djs_storage.media_identities i
                 WHERE i.subject = v_subject::pg_catalog.uuid AND i.kind = 'storefront' AND i.disabled_at IS NULL) THEN
    RETURN false;
  END IF;
  IF p_name IS NULL OR p_name = '' OR pg_catalog.length(p_name) > 255 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.djs_v3_storefront_media m WHERE m.filename = p_name);
END
$fn$;

REVOKE ALL ON FUNCTION djs_storage.manager_may_access(), djs_storage.storefront_may_read(pg_catalog.text) FROM PUBLIC;
GRANT CREATE ON SCHEMA djs_storage TO djs_v3_media_gate;
ALTER FUNCTION djs_storage.manager_may_access() OWNER TO djs_v3_media_gate;
ALTER FUNCTION djs_storage.storefront_may_read(pg_catalog.text) OWNER TO djs_v3_media_gate;
REVOKE CREATE ON SCHEMA djs_storage FROM djs_v3_media_gate;

-- Self-check before recording the file: the gate's attributes and memberships; its privileges exactly as above; the table's
-- row level security, its one policy and its access list; the two functions; no runtime login or PUBLIC reaching any of it.
DO $check$
DECLARE problem pg_catalog.text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'djs_v3_media_gate' AND NOT r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolinherit
                 AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication AND NOT r.rolbypassrls)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = 'djs_v3_media_gate'::pg_catalog.regrole) THEN
    RAISE EXCEPTION 'V3 install: djs_v3_media_gate is not a NOLOGIN role without attributes and memberships';
  END IF;
  IF pg_catalog.pg_get_userbyid((SELECT n.nspowner FROM pg_catalog.pg_namespace n WHERE n.nspname = 'djs_storage')) <> current_user THEN
    RAISE EXCEPTION 'V3 install: schema djs_storage is not owned by the installer';
  END IF;
  SELECT pg_catalog.string_agg(r.rolname || ' ' || p.privilege || ' ' || o.what, ', ') INTO problem
  FROM (VALUES ('djs_v3_manager'), ('djs_v3_storefront'), ('djs_v3_media_gate'), ('public')) AS r(rolname)
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
  CROSS JOIN (VALUES ('djs_storage.media_identities')) AS o(what)
  WHERE pg_catalog.has_table_privilege(r.rolname, o.what, p.privilege) AND NOT (r.rolname = 'djs_v3_media_gate' AND p.privilege = 'SELECT');
  IF problem IS NOT NULL OR NOT pg_catalog.has_table_privilege('djs_v3_media_gate', 'djs_storage.media_identities', 'SELECT') THEN
    RAISE EXCEPTION 'V3 install: privileges on djs_storage.media_identities: %', coalesce(problem, 'djs_v3_media_gate cannot read it');
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'djs_storage.media_identities'::pg_catalog.regclass)
     OR (SELECT pg_catalog.count(*) FROM pg_catalog.pg_policy p WHERE p.polrelid = 'djs_storage.media_identities'::pg_catalog.regclass) <> 1 THEN
    RAISE EXCEPTION 'V3 install: djs_storage.media_identities must have row level security and exactly its one policy';
  END IF;
  SELECT pg_catalog.string_agg(r.rolname || ' ' || p.privilege, ', ') INTO problem
  FROM (VALUES ('djs_v3_manager'), ('djs_v3_storefront'), ('public')) AS r(rolname) CROSS JOIN (VALUES ('USAGE'), ('CREATE')) AS p(privilege)
  WHERE pg_catalog.has_schema_privilege(r.rolname, 'djs_storage', p.privilege);
  IF problem IS NOT NULL OR pg_catalog.has_schema_privilege('djs_v3_media_gate', 'djs_storage', 'CREATE') OR NOT pg_catalog.has_schema_privilege('djs_v3_media_gate', 'djs_storage', 'USAGE') THEN
    RAISE EXCEPTION 'V3 install: privileges on schema djs_storage: %', coalesce(problem, 'djs_v3_media_gate must hold USAGE only');
  END IF;
  IF pg_catalog.has_table_privilege('djs_v3_media_gate', 'public.djs_v3_storefront_media', 'SELECT')
     OR NOT pg_catalog.has_column_privilege('djs_v3_media_gate', 'public.djs_v3_storefront_media', 'filename', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.djs_v3_storefront_media'::pg_catalog.regclass AND a.attnum > 0
                AND a.attname <> 'filename' AND pg_catalog.has_column_privilege('djs_v3_media_gate', a.attrelid, a.attnum, 'SELECT')) THEN
    RAISE EXCEPTION 'V3 install: djs_v3_media_gate must read exactly the column filename of public.djs_v3_storefront_media';
  END IF;
  SELECT pg_catalog.string_agg(f.oid::pg_catalog.regprocedure::pg_catalog.text, ', ') INTO problem
  FROM pg_catalog.pg_proc f
  WHERE f.oid IN ('djs_storage.manager_may_access()'::pg_catalog.regprocedure, 'djs_storage.storefront_may_read(text)'::pg_catalog.regprocedure)
    AND (NOT f.prosecdef OR pg_catalog.pg_get_userbyid(f.proowner) <> 'djs_v3_media_gate'
      OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
      OR pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE'));
  IF problem IS NOT NULL OR (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc f WHERE f.pronamespace = 'djs_storage'::pg_catalog.regnamespace) <> 2 THEN
    RAISE EXCEPTION 'V3 install: the media storage gate functions are not as reviewed: %', coalesce(problem, 'schema djs_storage must hold exactly its two functions');
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (17, '17-media-storage-gate.sql');
COMMIT;
