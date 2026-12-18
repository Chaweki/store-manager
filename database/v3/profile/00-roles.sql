-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the runtime logins and the install ledger. Position 0 of the profile.
-- There is no writer or issuer login. The Manager login's grants are those of the earlier staged roles'
-- "conservative staged profile" (its djs_v205_runtime lines) with the login renamed.
-- Passwords are never set here: the operator sets them afterwards as client-side SCRAM verifiers.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 0 of the profile).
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
  IF pg_catalog.to_regclass('public.djs_v3_install_ledger') IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: this database already holds a V3 profile, or part of one';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = ANY (ARRAY['djs_v3_manager', 'djs_v3_storefront', 'djs_v3_authority', 'djs_product_editor', 'djs_draft_creator', 'djs_runtime_auth', 'djs_runtime_collections', 'djs_runtime_media', 'djs_runtime_currency'])) THEN
    RAISE EXCEPTION 'V3 install: a V3 role already exists in this cluster (roles are cluster-wide; install on a fresh cluster)';
  END IF;
END
$guard$;

CREATE ROLE djs_v3_manager LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE djs_v3_storefront LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20;
GRANT USAGE ON SCHEMA public TO djs_v3_manager, djs_v3_storefront;
-- Role-level settings hold whatever a client or a transaction pooler forwards (the earlier staged roles' values).
ALTER ROLE djs_v3_manager SET statement_timeout = '30s';
ALTER ROLE djs_v3_manager SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE djs_v3_manager SET lock_timeout = '5s';
ALTER ROLE djs_v3_storefront SET statement_timeout = '10s';
ALTER ROLE djs_v3_storefront SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE djs_v3_storefront SET default_transaction_read_only = on;

-- The earlier staged roles' conservative staged profile, djs_v205_runtime → djs_v3_manager:
GRANT SELECT ON ALL TABLES IN SCHEMA public TO djs_v3_manager;
GRANT INSERT, UPDATE, DELETE ON public.payload_preferences, public.payload_preferences_rels TO djs_v3_manager;
GRANT DELETE ON public.payload_locked_documents TO djs_v3_manager;
GRANT INSERT ON public.jewelry_collections, public.jewelry_scenes TO djs_v3_manager;
GRANT UPDATE (stable_id, updated_at, created_at, _status) ON public.jewelry_collections TO djs_v3_manager;
GRANT UPDATE (stable_id, scene_key, updated_at, created_at) ON public.jewelry_scenes TO djs_v3_manager;
GRANT INSERT, UPDATE, DELETE ON public.jewelry_collections_locales, public._jewelry_collections_v, public._jewelry_collections_v_locales TO djs_v3_manager;
GRANT INSERT ON public.gold_quotes, public.calculated_price_drafts, public.calculated_price_overlap_reviews, public.calculated_price_basis_acknowledgements, public.calculated_price_approvals TO djs_v3_manager;
GRANT UPDATE (superseded_at) ON public.gold_quotes, public.calculated_price_drafts, public.calculated_price_overlap_reviews, public.calculated_price_approvals TO djs_v3_manager;
DO $sequences$
DECLARE sequence_name pg_catalog.text;
BEGIN
  IF pg_catalog.has_schema_privilege('djs_v3_manager', 'public', 'CREATE') OR pg_catalog.has_schema_privilege('djs_v3_storefront', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'V3 install: a runtime login inherits CREATE on the application schema';
  END IF;
  FOR sequence_name IN
    SELECT s.oid::pg_catalog.regclass::pg_catalog.text
    FROM pg_catalog.pg_class s JOIN pg_catalog.pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
    JOIN pg_catalog.pg_class t ON t.oid = d.refobjid JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
    WHERE s.relkind = 'S' AND n.nspname = 'public'
      AND t.relname IN ('payload_preferences', 'payload_preferences_rels', 'jewelry_collections', 'jewelry_collections_locales', '_jewelry_collections_v', '_jewelry_collections_v_locales', 'jewelry_scenes', 'gold_quotes', 'calculated_price_drafts', 'calculated_price_overlap_reviews', 'calculated_price_basis_acknowledgements', 'calculated_price_approvals')
  LOOP
    EXECUTE pg_catalog.format('GRANT USAGE, SELECT ON SEQUENCE %s TO djs_v3_manager', sequence_name);
  END LOOP;
END
$sequences$;

-- The storefront: SELECT on the ten tables readPublicCatalog (src/cms/storefront-reader.ts) reads, nothing else.
GRANT SELECT ON public.jewelry_products, public.jewelry_products_locales, public.jewelry_products_images, public.jewelry_media,
  public.jewelry_scenes, public.jewelry_scenes_rels, public.jewelry_collections, public.jewelry_collections_locales,
  public.store_currency, public.store_settings TO djs_v3_storefront;

-- The install ledger, created after the Manager's table grant so that no runtime login can read it. Each file of the
-- profile checks it in its guard and records itself last.
CREATE TABLE public.djs_v3_install_ledger (
  position pg_catalog.int4 PRIMARY KEY CHECK (position >= 0),
  file pg_catalog.text NOT NULL UNIQUE,
  installed_at pg_catalog.timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
REVOKE ALL ON public.djs_v3_install_ledger FROM PUBLIC;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (0, '00-roles.sql');
COMMIT;
