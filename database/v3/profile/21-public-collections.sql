-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · public collections. Position 21 of the profile.
--
-- What it changes (nothing else: files 00 to 20 stay byte for byte):
--
-- public.djs_v3_storefront_collections, the storefront's collections view (file 14), is replaced in place: same name,
-- same rows, same first two columns, same security barrier, same owner and the same SELECT for djs_v3_storefront only
-- (CREATE OR REPLACE VIEW keeps the grants). It holds, as before, the id and the key (`stable_id`) of every collection
-- that a published product names, whatever the collection's status: the catalogue and the public photo route
-- (src/server/modules/jewelry-media/public-eligibility.ts) still list a published piece only when its collection has a
-- key, so a published piece of a draft collection keeps its scene and its photo, and a piece of a collection without a
-- key stays out, as before. Published collections are public: the view adds the French and the Arabic names
-- (`name_fr`, `name_ar`, at the end, as CREATE OR REPLACE VIEW requires), both or neither, and only for a published
-- collection with a key and both names. A draft collection's names are never readable by the storefront; its key was
-- already (file 14), and stays, as the photo route needs it (a view without the draft collections' keys breaks that
-- piece's photo). A rename is read on the next request: the view is not materialized.
--
-- The storefront keeps every other rule: product eligibility, the media views and the Storage gate are unchanged, and
-- which published pieces a collection page lists is still decided by the catalogue's projection (src/cms/catalog.ts).
-- An application that predates this file reads `id, stable_id` from it and finds exactly the rows of file 14's view; an
-- application of this file reads the names only when the view has them (src/cms/storefront-reader.ts) and otherwise
-- reads as before. Either may run first.
--
-- The homepage's collection floor: database-level collection publication validation, as an additive profile change
-- that modifies no file 00–20 and weakens no existing permission. File 20's publish definer refuses a document that
-- names a piece not published now (DH009) but knows nothing of collections. This file adds the same floor for
-- collections, without changing file 20: a BEFORE INSERT trigger on public.djs_v3_homepage_versions (every publication
-- appends one version, whoever appends it), whose function refuses (DH011) a version that shows a collection the
-- database does not hold as published with at least one published piece: the showcase on « Une collection », or a
-- « Collection à la une » not hidden (`hidden` anything but JSON true), its reference missing, not a JSON number,
-- unknown, a draft or without a published piece. As DH009, it is a floor: the Manager's checks (the shop's own rule,
-- the minimum number of pieces) run first in the same transaction. The function is a djs_v3_authority SECURITY DEFINER
-- with the pinned search_path, as file 20's trigger function; no runtime login and not PUBLIC can execute it, and the
-- trigger fires whatever the inserting role. djs_v3_authority (no login; it acts only through its definers) gains two
-- column reads, nothing else: jewelry_collections (id, _status) and jewelry_products (collection_id), the latter beside
-- the (id, _status) file 20 granted for DH009. No grant of any runtime login changes.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 21 of the profile).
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
    RAISE EXCEPTION 'V3 install: 21-public-collections.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql,19:19-r29-multi-currency.sql,20:20-homepage.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql,19:19-r29-multi-currency.sql,20:20-homepage.sql' THEN
    RAISE EXCEPTION 'V3 install: 21-public-collections.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE OR REPLACE VIEW public.djs_v3_storefront_collections WITH (security_barrier = true) AS
SELECT c.id, c.stable_id,
  CASE WHEN c._status = 'published' AND c.stable_id IS NOT NULL AND fr.name IS NOT NULL AND ar.name IS NOT NULL THEN fr.name END AS name_fr,
  CASE WHEN c._status = 'published' AND c.stable_id IS NOT NULL AND fr.name IS NOT NULL AND ar.name IS NOT NULL THEN ar.name END AS name_ar
FROM public.jewelry_collections c
LEFT JOIN public.jewelry_collections_locales fr ON fr._parent_id = c.id AND fr._locale = 'fr'
LEFT JOIN public.jewelry_collections_locales ar ON ar._parent_id = c.id AND ar._locale = 'ar'
WHERE EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p._status = 'published' AND p.collection_id = c.id);

-- The homepage's collection floor ---------------------------------------------------------------------------------
GRANT djs_v3_authority TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;
GRANT SELECT (id, _status) ON public.jewelry_collections TO djs_v3_authority;
GRANT SELECT (collection_id) ON public.jewelry_products TO djs_v3_authority;

-- Refuses a published version that shows a collection not published now with a published piece (DH011).
CREATE FUNCTION public.djs_v3_homepage_collection_floor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT NEW.document #> '{showcase,collection}' AS ref
      WHERE NEW.document #>> '{showcase,source}' = 'collection'
      UNION ALL
      SELECT s.value -> 'collection'
      FROM pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(NEW.document -> 'sections') = 'array' THEN NEW.document -> 'sections' ELSE '[]'::pg_catalog.jsonb END) AS s
      WHERE pg_catalog.jsonb_typeof(s.value) = 'object' AND s.value ->> 'type' = 'collection' AND (s.value -> 'hidden') IS DISTINCT FROM 'true'::pg_catalog.jsonb
    ) AS r
    WHERE r.ref IS NULL OR pg_catalog.jsonb_typeof(r.ref) <> 'number'
       OR NOT EXISTS (
         SELECT 1 FROM public.jewelry_collections AS c
         WHERE c.id::pg_catalog.numeric = (r.ref #>> '{}')::pg_catalog.numeric AND c._status = 'published'
           AND EXISTS (SELECT 1 FROM public.jewelry_products AS p WHERE p.collection_id = c.id AND p._status = 'published'))
  ) THEN
    RAISE EXCEPTION 'homepage-collection-unavailable' USING ERRCODE = 'DH011';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.djs_v3_homepage_collection_floor() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_homepage_collection_floor() OWNER TO djs_v3_authority;
REVOKE CREATE ON SCHEMA public FROM djs_v3_authority;
CREATE TRIGGER djs_v3_homepage_collection_floor BEFORE INSERT ON public.djs_v3_homepage_versions
  FOR EACH ROW EXECUTE FUNCTION public.djs_v3_homepage_collection_floor();
REVOKE djs_v3_authority FROM CURRENT_USER GRANTED BY CURRENT_USER;

-- Self-check before recording the file -------------------------------------------------------------------------------
DO $check$
BEGIN
  -- Exactly the four columns, in order; a security barrier owned by the database's owner, as file 14 made it.
  IF (SELECT pg_catalog.string_agg(a.attname::pg_catalog.text, ',' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = 'public.djs_v3_storefront_collections'::pg_catalog.regclass AND a.attnum > 0 AND NOT a.attisdropped)
       IS DISTINCT FROM 'id,stable_id,name_fr,name_ar'
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = 'public.djs_v3_storefront_collections'::pg_catalog.regclass
                AND (c.reloptions IS DISTINCT FROM ARRAY['security_barrier=true']::pg_catalog.text[]
                  OR c.relowner IS DISTINCT FROM (SELECT d.datdba FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()))) THEN
    RAISE EXCEPTION 'V3 install: the collections view is not as reviewed';
  END IF;
  -- The storefront reads it; neither the Manager nor PUBLIC does, and nobody writes it.
  IF NOT pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_storefront_collections', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_manager', 'public.djs_v3_storefront_collections', 'SELECT')
     OR pg_catalog.has_table_privilege('public', 'public.djs_v3_storefront_collections', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_storefront_collections', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
     OR pg_catalog.has_table_privilege('djs_v3_storefront', 'public.jewelry_collections_locales', 'SELECT') THEN
    RAISE EXCEPTION 'V3 install: the collections view is not read as reviewed';
  END IF;
  -- The floor: djs_v3_authority's SECURITY DEFINER with the pinned search_path, executable by no runtime login and not
  -- PUBLIC, fired before each insert of a homepage version, enabled; djs_v3_authority reads exactly the granted columns.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc f WHERE f.oid = 'public.djs_v3_homepage_collection_floor()'::pg_catalog.regprocedure
                 AND f.prosecdef AND pg_catalog.pg_get_userbyid(f.proowner) = 'djs_v3_authority'
                 AND f.proconfig IS NOT DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[])
     OR pg_catalog.has_function_privilege('djs_v3_manager', 'public.djs_v3_homepage_collection_floor()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('djs_v3_storefront', 'public.djs_v3_homepage_collection_floor()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('public', 'public.djs_v3_homepage_collection_floor()', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.djs_v3_homepage_versions'::pg_catalog.regclass
                    AND t.tgname = 'djs_v3_homepage_collection_floor' AND t.tgfoid = 'public.djs_v3_homepage_collection_floor()'::pg_catalog.regprocedure
                    AND t.tgenabled = 'O' AND NOT t.tgisinternal AND t.tgtype = 7)
     OR pg_catalog.has_table_privilege('djs_v3_authority', 'public.jewelry_collections', 'SELECT')
     OR NOT pg_catalog.has_column_privilege('djs_v3_authority', 'public.jewelry_collections', 'id', 'SELECT')
     OR NOT pg_catalog.has_column_privilege('djs_v3_authority', 'public.jewelry_collections', '_status', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_authority', 'public.jewelry_collections', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR NOT pg_catalog.has_column_privilege('djs_v3_authority', 'public.jewelry_products', 'collection_id', 'SELECT') THEN
    RAISE EXCEPTION 'V3 install: the homepage collection floor is not as reviewed';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles me ON me.rolname = current_user
             WHERE m.roleid = 'djs_v3_authority'::pg_catalog.regrole AND m.member = me.oid AND m.grantor = me.oid AND (m.set_option OR m.inherit_option)) THEN
    RAISE EXCEPTION 'V3 install: the installer kept a SET or INHERIT membership in djs_v3_authority';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (21, '21-public-collections.sql');
COMMIT;
