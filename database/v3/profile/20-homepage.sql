-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the homepage builder's storage and the pieces' first publication. Position 20 of the profile. The
-- homepage editor that writes through it is not part of this repository.
--
-- What it adds (nothing existing changes: files 00 to 19 stay byte for byte):
--
-- 1. public.djs_v3_product_first_publication: each piece's first publication date, set once and never changed.
--    It is its own table rather than a column of jewelry_products, so that the product table, its triggers and
--    the pinned product functions stay exactly as they are, and so that the backfill bumps no product revision. A
--    trigger on public._jewelry_products_v records it when a « published » version row is written (every publication
--    path writes one: djs_editor_lifecycle_publication, 05-010-lifecycle.sql), first come first kept. The backfill below
--    follows this rule: the earliest « published » version row of the piece, else, for a piece published now
--    with no such row (incomplete history), its creation date. A piece never published has no row.
--
-- 2. public.djs_v3_homepage (one row) and public.djs_v3_homepage_versions (append-only): one homepage document per
--    deployment. The row holds the draft (or none), the revision every write compares
--    (expectedRevision) and a pointer to the published version. A version is never changed or removed.
--
-- 3. Four definers, each the store-settings pattern (13-096-store-settings.sql): owned by djs_v3_authority,
--    SECURITY DEFINER, search_path = pg_catalog, pg_temp, a 5 s lock cap, the active owner and the live session locked
--    FOR SHARE, the row locked FOR UPDATE before its revision is compared, fixed SQLSTATE refusals and no value in any
--    message; EXECUTE for djs_v3_manager only. The Manager takes djs_runtime_authority_hold first, as for the store
--    settings.
--    - save: replaces the draft;
--    - discard: removes the draft;
--    - publish: the stored draft, never a document sent with the call. It refuses an unchanged draft (DH008) and a
--      draft that names a piece not published now in the showcase or in a shown selection (DH009), appends the
--      version, points the shop at it and clears the draft. The Manager runs the full publication checks
--      first, in the same transaction; these two are the database's own floor;
--    - restore: copies a version into the draft, never to the shop, so a restored version meets the current checks
--      before it can be published again: restoring a previous version never bypasses the current publication
--      validation.
--    Refusals: DH001 invalid input, DH002 no active owner or live session, DH005 stale revision, DH006 no draft, DH007
--    no homepage row, DH008 unchanged, DH009 a piece not published, DH010 no such version.
--
-- 4. Two storefront views (security barriers, owned by the installer, SELECT for djs_v3_storefront only):
--    - djs_v3_storefront_homepage: the published document only (never a draft, an older version, an author or a
--      timestamp other than its publication);
--    - djs_v3_storefront_first_publications: the id, slug and first publication date of each piece published now.
--    The shop resolves every reference of the document against the published catalogue it reads at each render, so
--    an unpublished piece never shows, whatever the document says.
--
-- Files 00 to 19 are unchanged: an installed profile of 20 files is exactly the profile before this file, and the
-- verifier names it as such. Upgrading such a database is this file (database/v3/install.ts upgradeV3Profile),
-- applied by the installer, which hands the functions to djs_v3_authority through a SET and INHERIT membership it grants
-- itself here and revokes before the end, as file 16 does.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 20 of the profile).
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
    RAISE EXCEPTION 'V3 install: 20-homepage.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql,19:19-r29-multi-currency.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql,19:19-r29-multi-currency.sql' THEN
    RAISE EXCEPTION 'V3 install: 20-homepage.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

GRANT djs_v3_authority TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;

-- 1. First publication -------------------------------------------------------------------------------------------------

CREATE TABLE public.djs_v3_product_first_publication (
  product_id pg_catalog.int4 PRIMARY KEY CHECK (product_id > 0),
  first_published_at pg_catalog.timestamptz NOT NULL,
  -- Which rule gave the date: a publication seen by the trigger, or the backfill from history or from creation.
  source pg_catalog.text NOT NULL CHECK (source IN ('publication', 'backfill-version', 'backfill-created'))
);
REVOKE ALL ON public.djs_v3_product_first_publication FROM PUBLIC;
GRANT SELECT, INSERT ON public.djs_v3_product_first_publication TO djs_v3_authority;
GRANT SELECT ON public.djs_v3_product_first_publication TO djs_v3_manager;

-- The backfill: the earliest « published » version row, else the creation date of a piece published now.
INSERT INTO public.djs_v3_product_first_publication (product_id, first_published_at, source)
SELECT v.parent_id, pg_catalog.min(v.created_at), 'backfill-version'
FROM public._jewelry_products_v v
JOIN public.jewelry_products p ON p.id = v.parent_id
WHERE v.version__status = 'published'
GROUP BY v.parent_id;
INSERT INTO public.djs_v3_product_first_publication (product_id, first_published_at, source)
SELECT p.id, p.created_at, 'backfill-created'
FROM public.jewelry_products p
WHERE p._status = 'published'
  AND NOT EXISTS (SELECT 1 FROM public.djs_v3_product_first_publication f WHERE f.product_id = p.id);

-- Every later publication: the first « published » version row of a piece gives its date; later ones change nothing.
CREATE FUNCTION public.djs_v3_first_publication_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF NEW.parent_id IS NOT NULL AND NEW.parent_id > 0 THEN
    INSERT INTO public.djs_v3_product_first_publication (product_id, first_published_at, source)
    VALUES (NEW.parent_id, coalesce(NEW.created_at, pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp())), 'publication')
    ON CONFLICT (product_id) DO NOTHING;
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER djs_v3_first_publication AFTER INSERT ON public._jewelry_products_v
  FOR EACH ROW WHEN (NEW.version__status = 'published') EXECUTE FUNCTION public.djs_v3_first_publication_record();

-- 2. The homepage document ---------------------------------------------------------------------------------------------

CREATE TABLE public.djs_v3_homepage_versions (
  id pg_catalog.int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document pg_catalog.jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(document) = 'object' AND pg_catalog.octet_length(document::pg_catalog.text) <= 131072),
  areas pg_catalog.text[] NOT NULL CHECK (pg_catalog.cardinality(areas) BETWEEN 1 AND 4
    AND areas <@ ARRAY['showcase', 'texts', 'ambiance', 'sections']::pg_catalog.text[]),
  published_at pg_catalog.timestamptz NOT NULL,
  published_by pg_catalog.int4 NOT NULL CHECK (published_by > 0)
);
CREATE TABLE public.djs_v3_homepage (
  id pg_catalog.int4 PRIMARY KEY CHECK (id = 1),
  revision pg_catalog.int4 NOT NULL CHECK (revision >= 1),
  draft pg_catalog.jsonb CHECK (draft IS NULL OR (pg_catalog.jsonb_typeof(draft) = 'object' AND pg_catalog.octet_length(draft::pg_catalog.text) <= 131072)),
  draft_saved_at pg_catalog.timestamptz,
  draft_saved_by pg_catalog.int4 CHECK (draft_saved_by > 0),
  published_version pg_catalog.int8 REFERENCES public.djs_v3_homepage_versions (id),
  updated_at pg_catalog.timestamptz NOT NULL,
  CHECK ((draft IS NULL) = (draft_saved_at IS NULL) AND (draft IS NULL) = (draft_saved_by IS NULL))
);
-- Revision 1, no draft, nothing published: the shop shows exactly what it showed before this file.
INSERT INTO public.djs_v3_homepage (id, revision, updated_at) VALUES (1, 1, pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()));
REVOKE ALL ON public.djs_v3_homepage, public.djs_v3_homepage_versions FROM PUBLIC;
GRANT SELECT (id, revision, draft, published_version), UPDATE (revision, draft, draft_saved_at, draft_saved_by, published_version, updated_at) ON public.djs_v3_homepage TO djs_v3_authority;
GRANT SELECT (id, document), INSERT (document, areas, published_at, published_by) ON public.djs_v3_homepage_versions TO djs_v3_authority;
-- The publication floor reads which pieces are published now.
GRANT SELECT (id, _status) ON public.jewelry_products TO djs_v3_authority;
-- The Manager reads the owner's state; it writes only through the functions below.
GRANT SELECT ON public.djs_v3_homepage, public.djs_v3_homepage_versions TO djs_v3_manager;

-- The draft's checks every write shares: an object with exactly the document's five fields (the Manager's
-- document parser holds the full stored form; the Manager sends only documents that meet it).

-- Saves the draft, if the row is still at p_revision. Returns the new revision.
CREATE FUNCTION public.djs_v3_homepage_save(p_owner pg_catalog.int4, p_session pg_catalog.text, p_revision pg_catalog.int4, p_draft pg_catalog.jsonb) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_revision pg_catalog.int4; v_now pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_revision IS NULL OR p_revision <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_draft IS NULL OR pg_catalog.jsonb_typeof(p_draft) <> 'object' OR pg_catalog.octet_length(p_draft::pg_catalog.text) > 131072
     OR (SELECT pg_catalog.array_agg(k ORDER BY k) FROM pg_catalog.jsonb_object_keys(p_draft) AS k) IS DISTINCT FROM ARRAY['ambiance', 'sections', 'showcase', 'texts', 'translation']::pg_catalog.text[]
     OR pg_catalog.jsonb_typeof(p_draft -> 'showcase') <> 'object' OR pg_catalog.jsonb_typeof(p_draft -> 'sections') <> 'array' THEN
    RAISE EXCEPTION 'homepage-input-invalid' USING ERRCODE = 'DH001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  SELECT h.revision INTO v_revision FROM public.djs_v3_homepage AS h WHERE h.id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-state-unreadable' USING ERRCODE = 'DH007';
  END IF;
  IF v_revision <> p_revision THEN
    RAISE EXCEPTION 'homepage-revision-stale' USING ERRCODE = 'DH005';
  END IF;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  UPDATE public.djs_v3_homepage AS h SET draft = p_draft, draft_saved_at = v_now, draft_saved_by = p_owner, revision = v_revision + 1, updated_at = v_now
    WHERE h.id = 1 RETURNING h.revision INTO v_revision;
  RETURN v_revision;
END
$fn$;

-- Removes the draft (« Annuler les modifications »), if the row is still at p_revision. Returns the new revision.
CREATE FUNCTION public.djs_v3_homepage_discard(p_owner pg_catalog.int4, p_session pg_catalog.text, p_revision pg_catalog.int4) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_revision pg_catalog.int4; v_has_draft pg_catalog.bool; v_now pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_revision IS NULL OR p_revision <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'homepage-input-invalid' USING ERRCODE = 'DH001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  SELECT h.revision, h.draft IS NOT NULL INTO v_revision, v_has_draft FROM public.djs_v3_homepage AS h WHERE h.id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-state-unreadable' USING ERRCODE = 'DH007';
  END IF;
  IF v_revision <> p_revision THEN
    RAISE EXCEPTION 'homepage-revision-stale' USING ERRCODE = 'DH005';
  END IF;
  IF NOT v_has_draft THEN
    RAISE EXCEPTION 'homepage-no-draft' USING ERRCODE = 'DH006';
  END IF;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  UPDATE public.djs_v3_homepage AS h SET draft = NULL, draft_saved_at = NULL, draft_saved_by = NULL, revision = v_revision + 1, updated_at = v_now
    WHERE h.id = 1 RETURNING h.revision INTO v_revision;
  RETURN v_revision;
END
$fn$;

-- Publishes the stored draft, if the row is still at p_revision: the database's floor (an unchanged draft or a piece not
-- published now is refused), a new version, the shop's pointer, no draft. p_areas: what changed, for the history list.
-- Returns the new revision.
CREATE FUNCTION public.djs_v3_homepage_publish(p_owner pg_catalog.int4, p_session pg_catalog.text, p_revision pg_catalog.int4, p_areas pg_catalog.text[]) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_revision pg_catalog.int4; v_draft pg_catalog.jsonb; v_published pg_catalog.jsonb; v_version pg_catalog.int8; v_now pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_revision IS NULL OR p_revision <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_areas IS NULL OR pg_catalog.cardinality(p_areas) NOT BETWEEN 1 AND 4 OR pg_catalog.array_position(p_areas, NULL) IS NOT NULL
     OR NOT (p_areas <@ ARRAY['showcase', 'texts', 'ambiance', 'sections']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'homepage-input-invalid' USING ERRCODE = 'DH001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  SELECT h.revision, h.draft, v.document INTO v_revision, v_draft, v_published
    FROM public.djs_v3_homepage AS h LEFT JOIN public.djs_v3_homepage_versions AS v ON v.id = h.published_version WHERE h.id = 1 FOR UPDATE OF h;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-state-unreadable' USING ERRCODE = 'DH007';
  END IF;
  IF v_revision <> p_revision THEN
    RAISE EXCEPTION 'homepage-revision-stale' USING ERRCODE = 'DH005';
  END IF;
  IF v_draft IS NULL THEN
    RAISE EXCEPTION 'homepage-no-draft' USING ERRCODE = 'DH006';
  END IF;
  IF v_draft = v_published THEN
    RAISE EXCEPTION 'homepage-unchanged' USING ERRCODE = 'DH008';
  END IF;
  -- Every piece the shop would show: a manual showcase's list and each shown selection's pieces. Each must be a product
  -- id published now; anything else (another JSON type, a fraction, an unknown or unpublished piece) is refused.
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT m.value AS ref
      FROM pg_catalog.jsonb_array_elements(CASE WHEN v_draft #>> '{showcase,source}' = 'manual' AND pg_catalog.jsonb_typeof(v_draft #> '{showcase,manual}') = 'array'
        THEN v_draft #> '{showcase,manual}' ELSE '[]'::pg_catalog.jsonb END) AS m
      UNION ALL
      SELECT e.value
      FROM pg_catalog.jsonb_array_elements(v_draft -> 'sections') AS s
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(s.value) = 'object' AND s.value ->> 'type' = 'selection'
        AND s.value -> 'hidden' = 'false'::pg_catalog.jsonb AND pg_catalog.jsonb_typeof(s.value -> 'pieces') = 'array' THEN s.value -> 'pieces' ELSE '[]'::pg_catalog.jsonb END) AS e
    ) AS r
    WHERE pg_catalog.jsonb_typeof(r.ref) <> 'number'
       OR NOT EXISTS (SELECT 1 FROM public.jewelry_products AS p WHERE p.id::pg_catalog.numeric = (r.ref #>> '{}')::pg_catalog.numeric AND p._status = 'published')
  ) THEN
    RAISE EXCEPTION 'homepage-piece-unpublished' USING ERRCODE = 'DH009';
  END IF;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  INSERT INTO public.djs_v3_homepage_versions (document, areas, published_at, published_by) VALUES (v_draft, p_areas, v_now, p_owner) RETURNING id INTO v_version;
  UPDATE public.djs_v3_homepage AS h SET published_version = v_version, draft = NULL, draft_saved_at = NULL, draft_saved_by = NULL, revision = v_revision + 1, updated_at = v_now
    WHERE h.id = 1 RETURNING h.revision INTO v_revision;
  RETURN v_revision;
END
$fn$;

-- Copies a published version into the draft (never to the shop), if the row is still at p_revision. Returns the new
-- revision.
CREATE FUNCTION public.djs_v3_homepage_restore(p_owner pg_catalog.int4, p_session pg_catalog.text, p_revision pg_catalog.int4, p_version pg_catalog.int8) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_revision pg_catalog.int4; v_document pg_catalog.jsonb; v_now pg_catalog.timestamptz;
BEGIN
  IF cap = pg_catalog.make_interval() OR cap > pg_catalog.make_interval(secs => 5) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_revision IS NULL OR p_revision <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_version IS NULL OR p_version <= 0 THEN
    RAISE EXCEPTION 'homepage-input-invalid' USING ERRCODE = 'DH001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-authority-refused' USING ERRCODE = 'DH002';
  END IF;
  SELECT h.revision INTO v_revision FROM public.djs_v3_homepage AS h WHERE h.id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-state-unreadable' USING ERRCODE = 'DH007';
  END IF;
  IF v_revision <> p_revision THEN
    RAISE EXCEPTION 'homepage-revision-stale' USING ERRCODE = 'DH005';
  END IF;
  SELECT v.document INTO v_document FROM public.djs_v3_homepage_versions AS v WHERE v.id = p_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'homepage-version-unknown' USING ERRCODE = 'DH010';
  END IF;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  UPDATE public.djs_v3_homepage AS h SET draft = v_document, draft_saved_at = v_now, draft_saved_by = p_owner, revision = v_revision + 1, updated_at = v_now
    WHERE h.id = 1 RETURNING h.revision INTO v_revision;
  RETURN v_revision;
END
$fn$;

REVOKE ALL ON FUNCTION public.djs_v3_first_publication_record(), public.djs_v3_homepage_save(integer, text, integer, jsonb),
  public.djs_v3_homepage_discard(integer, text, integer), public.djs_v3_homepage_publish(integer, text, integer, text[]),
  public.djs_v3_homepage_restore(integer, text, integer, bigint) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_first_publication_record() OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_homepage_save(integer, text, integer, jsonb) OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_homepage_discard(integer, text, integer) OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_homepage_publish(integer, text, integer, text[]) OWNER TO djs_v3_authority;
ALTER FUNCTION public.djs_v3_homepage_restore(integer, text, integer, bigint) OWNER TO djs_v3_authority;
REVOKE CREATE ON SCHEMA public FROM djs_v3_authority;
GRANT EXECUTE ON FUNCTION public.djs_v3_homepage_save(integer, text, integer, jsonb), public.djs_v3_homepage_discard(integer, text, integer),
  public.djs_v3_homepage_publish(integer, text, integer, text[]), public.djs_v3_homepage_restore(integer, text, integer, bigint) TO djs_v3_manager;
REVOKE djs_v3_authority FROM CURRENT_USER GRANTED BY CURRENT_USER;

-- 3. The storefront's two views ----------------------------------------------------------------------------------------

-- The published homepage document: one row, or none while nothing is published.
CREATE VIEW public.djs_v3_storefront_homepage WITH (security_barrier = true) AS
SELECT v.id AS version, v.document
FROM public.djs_v3_homepage h
JOIN public.djs_v3_homepage_versions v ON v.id = h.published_version
WHERE h.id = 1;

-- Each piece published now: its id (the document's references), its slug (the catalogue's key) and its first publication.
CREATE VIEW public.djs_v3_storefront_first_publications WITH (security_barrier = true) AS
SELECT p.id, p.slug, f.first_published_at
FROM public.jewelry_products p
LEFT JOIN public.djs_v3_product_first_publication f ON f.product_id = p.id
WHERE p._status = 'published'
ORDER BY p.id;

REVOKE ALL ON public.djs_v3_storefront_homepage, public.djs_v3_storefront_first_publications FROM PUBLIC;
GRANT SELECT ON public.djs_v3_storefront_homepage, public.djs_v3_storefront_first_publications TO djs_v3_storefront;

-- 4. Self-check before recording the file -----------------------------------------------------------------------------
DO $check$
DECLARE problem pg_catalog.text;
BEGIN
  -- No runtime login and not PUBLIC writes the three tables; the storefront reads none of them; the Manager reads them.
  SELECT pg_catalog.string_agg(r.rolname || ' ' || p.privilege || ' ' || t.name, ', ') INTO problem
  FROM (VALUES ('djs_v3_manager'), ('djs_v3_storefront'), ('public')) AS r(rolname)
  CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
  CROSS JOIN (VALUES ('public.djs_v3_homepage'), ('public.djs_v3_homepage_versions'), ('public.djs_v3_product_first_publication')) AS t(name)
  WHERE pg_catalog.has_table_privilege(r.rolname, t.name, p.privilege);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: write privileges on the homepage tables: %', problem;
  END IF;
  IF pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_homepage', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_homepage_versions', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_product_first_publication', 'SELECT')
     OR pg_catalog.has_table_privilege('public', 'public.djs_v3_homepage', 'SELECT')
     OR pg_catalog.has_table_privilege('public', 'public.djs_v3_homepage_versions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('djs_v3_manager', 'public.djs_v3_homepage', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('djs_v3_manager', 'public.djs_v3_homepage_versions', 'SELECT') THEN
    RAISE EXCEPTION 'V3 install: the homepage tables are not read as reviewed';
  END IF;
  -- The five functions: djs_v3_authority's SECURITY DEFINER functions with the pinned search_path; the four writes
  -- executable by djs_v3_manager only, the trigger function by no runtime login.
  SELECT pg_catalog.string_agg(f.oid::pg_catalog.regprocedure::pg_catalog.text, ', ') INTO problem
  FROM pg_catalog.pg_proc f
  WHERE f.oid IN ('public.djs_v3_first_publication_record()'::pg_catalog.regprocedure, 'public.djs_v3_homepage_save(integer, text, integer, jsonb)'::pg_catalog.regprocedure,
                  'public.djs_v3_homepage_discard(integer, text, integer)'::pg_catalog.regprocedure, 'public.djs_v3_homepage_publish(integer, text, integer, text[])'::pg_catalog.regprocedure,
                  'public.djs_v3_homepage_restore(integer, text, integer, bigint)'::pg_catalog.regprocedure)
    AND (NOT f.prosecdef OR pg_catalog.pg_get_userbyid(f.proowner) <> 'djs_v3_authority'
      OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
      OR pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE') <> (f.proname <> 'djs_v3_first_publication_record')
      OR pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE'));
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: the homepage functions are not as reviewed: %', problem;
  END IF;
  -- The two views: security barriers the storefront reads, nobody else.
  IF NOT pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_storefront_homepage', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('djs_v3_storefront', 'public.djs_v3_storefront_first_publications', 'SELECT')
     OR pg_catalog.has_table_privilege('djs_v3_manager', 'public.djs_v3_storefront_homepage', 'SELECT')
     OR pg_catalog.has_table_privilege('public', 'public.djs_v3_storefront_homepage', 'SELECT')
     OR pg_catalog.has_table_privilege('public', 'public.djs_v3_storefront_first_publications', 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid IN ('public.djs_v3_storefront_homepage'::pg_catalog.regclass, 'public.djs_v3_storefront_first_publications'::pg_catalog.regclass)
                AND c.reloptions IS DISTINCT FROM ARRAY['security_barrier=true']::pg_catalog.text[]) THEN
    RAISE EXCEPTION 'V3 install: the homepage views are not as reviewed';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles me ON me.rolname = current_user
             WHERE m.roleid = 'djs_v3_authority'::pg_catalog.regrole AND m.member = me.oid AND m.grantor = me.oid AND (m.set_option OR m.inherit_option)) THEN
    RAISE EXCEPTION 'V3 install: the installer kept a SET or INHERIT membership in djs_v3_authority';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (20, '20-homepage.sql');
COMMIT;
