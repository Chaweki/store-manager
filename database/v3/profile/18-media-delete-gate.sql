-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the Manager storage identity's deletion boundary: the narrowest safe restriction of the Manager storage
-- credential's deletion capability. Position 18 of the profile.
--
-- Why. With file 17 alone, the bucket's DELETE policy admits the enabled Manager storage identity for every object of the
-- bucket: a Manager storage token deletes the photo of a published product, a draft or the library, and the media row then
-- names a file that is gone. The application deletes an object in exactly one case: the compensation of its own upload that
-- failed before its media row was committed. This file adds the function that the provisioning's DELETE policy calls
-- instead of manager_may_access(): it admits that compensation and refuses every recorded photo and every upload in flight.
--
-- What this file creates (no grant to an API role: the storage service's own provisioning, not part of this repository,
-- grants EXECUTE on this function to `authenticated` and points the DELETE policy at it; this file is portable):
-- - djs_storage.manager_may_delete(name): a VOLATILE SECURITY DEFINER function of djs_v3_media_gate with the pinned
--   search_path, answering one boolean. It is true only when, in that order:
--   1. the caller is the enabled Manager storage identity in a Storage request, checked exactly as manager_may_access();
--   2. the name is a non-empty text of at most 255 characters;
--   3. the transaction-scoped advisory lock (210, hashtext(name)) is free. An upload holds it from before its existence
--      check until its media row commits or rolls back (photo-create.ts, PHOTO_NAME_LOCK_CLASS 210); taking it here also
--      makes a concurrent upload of that name wait until Storage's DELETE transaction ends. A held lock is refused at
--      once (try-lock: no wait inside a Storage request);
--   4. no row of public.jewelry_media names the file. The function is VOLATILE, so under READ COMMITTED (Storage's
--      level) this query takes its own snapshot after the lock: a row that the upload holding the lock committed is seen.
--      Media rows are never deleted or renamed (no runtime login holds UPDATE or DELETE on public.jewelry_media; the
--      references to it are set null), so a recorded file stays recorded.
--   Disabling the Manager identity still withdraws deletion at the next request (step 1).
-- - djs_v3_media_gate receives SELECT on the one column `filename` of public.jewelry_media, for step 4: nothing else of the
--   table (no URL, size, alt text, focal point or product link) and nothing of any other base table.
--
-- Files 00 to 17 are unchanged: an installed profile of 18 files is exactly the profile before this file; the verifier
-- names it as such. Upgrading such a database is this file (install.ts
-- upgradeV3Profile), applied by the installer, which hands the function to djs_v3_media_gate through a SET and INHERIT
-- membership it grants itself here and revokes before the end, as file 16 does for djs_v3_authority.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 18 of the profile).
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
    RAISE EXCEPTION 'V3 install: 18-media-delete-gate.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql' THEN
    RAISE EXCEPTION 'V3 install: 18-media-delete-gate.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'djs_v3_media_gate')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname = 'djs_storage') THEN
    RAISE EXCEPTION 'V3 install: 18-media-delete-gate.sql needs the media storage gate of file 17';
  END IF;
  IF pg_catalog.to_regprocedure('djs_storage.manager_may_delete(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: djs_storage.manager_may_delete(text) already exists in this database';
  END IF;
END
$pre$;

-- ALTER … OWNER TO needs SET on the new owner (PostgreSQL 16+): a membership granted here and revoked below.
GRANT djs_v3_media_gate TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;

GRANT SELECT (filename) ON public.jewelry_media TO djs_v3_media_gate;

-- True only for the enabled Manager storage identity, in a Storage request as `authenticated`, for a file name that no upload
-- holds and no media row names.
CREATE FUNCTION djs_storage.manager_may_delete(p_name pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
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
                 WHERE i.subject = v_subject::pg_catalog.uuid AND i.kind = 'manager' AND i.disabled_at IS NULL) THEN
    RETURN false;
  END IF;
  IF p_name IS NULL OR p_name = '' OR pg_catalog.length(p_name) > 255 THEN
    RETURN false;
  END IF;
  -- An upload reserves its name with this transaction-scoped lock until it commits or rolls back (photo-create.ts,
  -- PHOTO_NAME_LOCK_CLASS 210): an object being uploaded is refused. Held here until Storage's transaction ends.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(210, pg_catalog.hashtext(p_name)) THEN
    RETURN false;
  END IF;
  -- VOLATILE: under READ COMMITTED this query takes a new snapshot, after the lock, so a row committed by the upload
  -- that held the lock is seen. Media rows are never deleted or renamed (no runtime login may UPDATE or DELETE them).
  RETURN NOT EXISTS (SELECT 1 FROM public.jewelry_media m WHERE m.filename = p_name);
END
$fn$;

REVOKE ALL ON FUNCTION djs_storage.manager_may_delete(pg_catalog.text) FROM PUBLIC;
GRANT CREATE ON SCHEMA djs_storage TO djs_v3_media_gate;
ALTER FUNCTION djs_storage.manager_may_delete(pg_catalog.text) OWNER TO djs_v3_media_gate;
REVOKE CREATE ON SCHEMA djs_storage FROM djs_v3_media_gate;
REVOKE djs_v3_media_gate FROM CURRENT_USER GRANTED BY CURRENT_USER;

-- Self-check before recording the file: the function as defined (owner, SECURITY DEFINER, VOLATILE, pinned search_path,
-- executable by no runtime login and not by PUBLIC); schema djs_storage holds exactly its three functions; the gate reads
-- exactly the column filename of public.jewelry_media and holds no other privilege on it; the gate still holds no CREATE
-- on djs_storage; the installer keeps no SET or INHERIT membership in the gate from this file.
DO $check$
DECLARE problem pg_catalog.text;
BEGIN
  SELECT pg_catalog.string_agg(f.oid::pg_catalog.regprocedure::pg_catalog.text, ', ') INTO problem
  FROM pg_catalog.pg_proc f
  WHERE f.oid = 'djs_storage.manager_may_delete(text)'::pg_catalog.regprocedure
    AND (NOT f.prosecdef OR f.provolatile <> 'v' OR pg_catalog.pg_get_userbyid(f.proowner) <> 'djs_v3_media_gate'
      OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
      OR pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE'));
  IF problem IS NOT NULL OR (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc f WHERE f.pronamespace = 'djs_storage'::pg_catalog.regnamespace) <> 3 THEN
    RAISE EXCEPTION 'V3 install: the media delete gate function is not as reviewed: %', coalesce(problem, 'schema djs_storage must hold exactly its three functions');
  END IF;
  SELECT pg_catalog.string_agg(p.privilege, ', ') INTO problem
  FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
  WHERE pg_catalog.has_table_privilege('djs_v3_media_gate', 'public.jewelry_media', p.privilege);
  IF problem IS NOT NULL
     OR NOT pg_catalog.has_column_privilege('djs_v3_media_gate', 'public.jewelry_media', 'filename', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a, (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(privilege)
                WHERE a.attrelid = 'public.jewelry_media'::pg_catalog.regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND NOT (a.attname = 'filename' AND p.privilege = 'SELECT')
                  AND pg_catalog.has_column_privilege('djs_v3_media_gate', a.attrelid, a.attnum, p.privilege)) THEN
    RAISE EXCEPTION 'V3 install: djs_v3_media_gate must read exactly the column filename of public.jewelry_media: %', coalesce(problem, 'column privileges differ');
  END IF;
  IF pg_catalog.has_schema_privilege('djs_v3_media_gate', 'djs_storage', 'CREATE') THEN
    RAISE EXCEPTION 'V3 install: djs_v3_media_gate kept CREATE on schema djs_storage';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles me ON me.rolname = current_user
             WHERE m.roleid = 'djs_v3_media_gate'::pg_catalog.regrole AND m.member = me.oid AND m.grantor = me.oid AND (m.set_option OR m.inherit_option)) THEN
    RAISE EXCEPTION 'V3 install: the installer kept a SET or INHERIT membership in djs_v3_media_gate';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (18, '18-media-delete-gate.sql');
COMMIT;
