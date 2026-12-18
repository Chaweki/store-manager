-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- V2 applied this file as administrator after 001, on a marked disposable test database or on a database the
-- operator confirmed by name, as its superuser; here the install guard below confirms the target. Never discard
-- outstanding receipts.
-- Creation and its receipt lookup run only under a one-time grant the writer consumed first in the same transaction
-- (the grant authority, file 01, applied before this file): the owner is the one the issuer authenticated, the
-- operation id and the five fields are the ones it validated, and the consumption holds the owner and session rows
-- FOR SHARE until the creation commits. The caller-supplied owner does not establish authority: it must equal the
-- grant's.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 4 of the profile).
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
    RAISE EXCEPTION 'V3 install: 04-002-creation-receipts.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql' THEN
    RAISE EXCEPTION 'V3 install: 04-002-creation-receipts.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;
DROP FUNCTION public.djs_create_bilingual_draft(text,text,text,text,text);
CREATE TABLE public.djs_creation_receipts (
  operation_id uuid PRIMARY KEY,
  owner_id text NOT NULL CHECK (owner_id ~ '^[1-9][0-9]{0,15}$'),
  payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
  product_id integer NOT NULL,
  stable_id text NOT NULL,
  UNIQUE (owner_id, operation_id)
);
GRANT CREATE ON SCHEMA public TO djs_draft_creator;
ALTER TABLE public.djs_creation_receipts OWNER TO djs_draft_creator;
REVOKE CREATE ON SCHEMA public FROM djs_draft_creator;
REVOKE ALL ON public.djs_creation_receipts FROM PUBLIC, djs_v3_manager;
-- One-time grant: the hold the transaction consumed, read and applied; never inserted, consumed, revoked or deleted.
GRANT SELECT (owner_id, session_id, operation_kind, operation_id, target_id, expected_revision, request_fingerprint, consumed_xact, applied_at, revoked_at),
  UPDATE (applied_at) ON public.djs_v3_holds TO djs_draft_creator;
GRANT EXECUTE ON FUNCTION public.djs_grant_applied(bigint, text, text, uuid, integer, text, text), public.djs_grant_fingerprint(text, integer, text, jsonb)
  TO djs_draft_creator;
CREATE FUNCTION public.djs_create_bilingual_draft(p_owner text, p_operation uuid, p_slug text, p_name_fr text, p_description_fr text, p_name_ar text, p_description_ar text)
RETURNS TABLE(product_id integer, stable_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $function$
DECLARE new_id integer; version_id integer; identity text; currency_value text; instant timestamptz; fingerprint bytea; existing public.djs_creation_receipts%ROWTYPE;
BEGIN
  IF p_slug IS NULL OR length(p_slug) > 120 OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    OR p_name_fr IS NULL OR p_name_ar IS NULL OR p_description_fr IS NULL OR p_description_ar IS NULL
    OR length(p_name_fr) > 120 OR length(p_name_ar) > 120 OR length(p_description_fr) > 2000 OR length(p_description_ar) > 2000
    OR (btrim(p_name_fr) = '' AND btrim(p_name_ar) = '' AND btrim(p_description_fr) = '' AND btrim(p_description_ar) = '') THEN
    RAISE EXCEPTION 'Invalid draft input' USING ERRCODE = '22023';
  END IF;
  IF p_owner IS NULL OR p_owner !~ '^[1-9][0-9]{0,15}$' OR p_operation IS NULL THEN
    RAISE EXCEPTION 'Invalid operation' USING ERRCODE = '22023';
  END IF;
  IF NOT public.djs_grant_applied(p_owner::pg_catalog.int8, NULL, 'create', p_operation, NULL, NULL, public.djs_grant_fingerprint('create', NULL, NULL,
       pg_catalog.jsonb_build_object('slug', p_slug, 'nameFr', p_name_fr, 'descriptionFr', p_description_fr, 'nameAr', p_name_ar, 'descriptionAr', p_description_ar))) THEN
    RAISE EXCEPTION 'Operation refused' USING ERRCODE = '42501';
  END IF;
  fingerprint := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(p_slug, p_name_fr, p_description_fr, p_name_ar, p_description_ar)::text, 'UTF8'));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_operation::text, 205));
  SELECT * INTO existing FROM public.djs_creation_receipts WHERE operation_id = p_operation;
  IF FOUND THEN
    IF existing.owner_id <> p_owner OR existing.payload_digest <> fingerprint THEN
      RAISE EXCEPTION 'Operation refused' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT existing.product_id, existing.stable_id;
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  SELECT currency::text INTO STRICT currency_value FROM public.store_currency WHERE id = 1;
  identity := 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::text;
  instant := pg_catalog.now();
  INSERT INTO public.jewelry_products (stable_id, slug, currency, _status)
  VALUES (identity, p_slug, currency_value::public.enum_jewelry_products_currency, 'draft') RETURNING id INTO new_id;
  INSERT INTO public.jewelry_products_locales (_parent_id, _locale, name, description)
  VALUES (new_id, 'fr', p_name_fr, p_description_fr), (new_id, 'ar', p_name_ar, p_description_ar);
  INSERT INTO public._jewelry_products_v (parent_id, version_stable_id, version_slug, version_currency, version__status, version_created_at, version_updated_at, latest)
  VALUES (new_id, identity, p_slug, currency_value::public.enum__jewelry_products_v_version_currency, 'draft', instant, instant, true) RETURNING id INTO version_id;
  INSERT INTO public._jewelry_products_v_locales (_parent_id, _locale, version_name, version_description)
  VALUES (version_id, 'fr', p_name_fr, p_description_fr), (version_id, 'ar', p_name_ar, p_description_ar);
  INSERT INTO public.djs_creation_receipts (operation_id, owner_id, payload_digest, product_id, stable_id)
  VALUES (p_operation, p_owner, fingerprint, new_id, identity);
  RETURN QUERY SELECT new_id, identity;
END $function$;

GRANT CREATE ON SCHEMA public TO djs_draft_creator;
ALTER FUNCTION public.djs_create_bilingual_draft(text,uuid,text,text,text,text,text) OWNER TO djs_draft_creator;
REVOKE CREATE ON SCHEMA public FROM djs_draft_creator;
REVOKE ALL ON FUNCTION public.djs_create_bilingual_draft(text,uuid,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_create_bilingual_draft(text,uuid,text,text,text,text,text) TO djs_v3_manager;
CREATE FUNCTION public.djs_get_creation_receipt(p_owner text, p_operation uuid)
RETURNS TABLE(product_id integer, stable_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $function$
BEGIN
  IF p_owner IS NULL OR p_owner !~ '^[1-9][0-9]{0,15}$' OR p_operation IS NULL
     OR NOT public.djs_grant_applied(p_owner::pg_catalog.int8, NULL, 'creation-receipt', p_operation, NULL, NULL,
       public.djs_grant_fingerprint('creation-receipt', NULL, NULL, '{}'::pg_catalog.jsonb)) THEN
    RAISE EXCEPTION 'Operation refused' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT r.product_id, r.stable_id FROM public.djs_creation_receipts r
  WHERE r.owner_id = p_owner AND r.operation_id = p_operation;
END $function$;
GRANT CREATE ON SCHEMA public TO djs_draft_creator;
ALTER FUNCTION public.djs_get_creation_receipt(text,uuid) OWNER TO djs_draft_creator;
REVOKE CREATE ON SCHEMA public FROM djs_draft_creator;
REVOKE ALL ON FUNCTION public.djs_get_creation_receipt(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_get_creation_receipt(text,uuid) TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (4, '04-002-creation-receipts.sql');
COMMIT;
