-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · every function of the application pins its search_path. Position 15 of the profile.
--
-- Why. A managed PostgreSQL service may keep PUBLIC's TEMPORARY privilege on its database (its services receive it only
-- that way), so on such a platform both runtime logins can create temporary objects. When a function does not list
-- pg_temp in its search_path, PostgreSQL searches the session's temporary schema FIRST for relation and type names
-- (never for functions or operators). Twenty-one trigger functions created by the migrations had no search_path of
-- their own; they run with the rights of whoever fires them, with that session's search_path. A Manager-credential
-- holder firing them by direct DML on the pricing tables could plant a temporary domain named `text`, `jsonb` or
-- `timestamptz` (for example over bpchar(1) or date) and change what the guard compares or stamps (this was shown
-- experimentally).
--
-- What. Exactly those 21 functions get `SET search_path = pg_catalog, pg_temp`: pg_catalog first, then pg_temp last,
-- like every other function of the profile and the migrations' definers. Their bodies are unchanged: every relation they
-- name is already `public.`-qualified and every function they call is a built-in, so pg_catalog-first resolution changes
-- nothing but the temporary schema's place. The file then checks that every function of schema public has exactly that
-- setting, and nothing else, before it records itself.
--
-- Files 00 to 14 are unchanged: an installed profile of 15 files is exactly the profile before this file; the verifier and
-- the installer name it as such and refuse it. Upgrading such a database is a separate procedure; this file's
-- guard accepts exactly that ledger, so the procedure can be this file.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 15 of the profile).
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
    RAISE EXCEPTION 'V3 install: 15-search-path-hardening.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql' THEN
    RAISE EXCEPTION 'V3 install: 15-search-path-hardening.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

ALTER FUNCTION public.djs_basis_ack_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_basis_ack_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_activation_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_activation_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_approval_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_approval_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_approval_selling_calculated() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_approval_successor_check() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calc_price_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calculated_draft_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calculated_draft_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_calculated_draft_successor_check() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_currency_lock() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_currency_price_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_currency_setting_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_gold_quote_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_gold_quote_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_gold_quote_successor_check() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_overlap_review_guard() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_overlap_review_no_truncate() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.djs_overlap_review_successor_check() SET search_path = pg_catalog, pg_temp;

-- The file checks its own result: every function and procedure of schema public has exactly one setting,
-- search_path = pg_catalog, pg_temp.
DO $check$
DECLARE unpinned pg_catalog.text;
BEGIN
  SELECT pg_catalog.string_agg(p.oid::pg_catalog.regprocedure::pg_catalog.text, ', ' ORDER BY p.oid::pg_catalog.regprocedure::pg_catalog.text) INTO unpinned
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
    AND p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[];
  IF unpinned IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: functions of public without search_path = pg_catalog, pg_temp: %', unpinned;
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (15, '15-search-path-hardening.sql');
COMMIT;
