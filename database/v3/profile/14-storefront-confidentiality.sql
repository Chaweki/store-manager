-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · the storefront's public data, enforced by the database. Position 14 of the profile.
--
-- Before this file, 00-roles.sql gives djs_v3_storefront SELECT on ten whole tables: the login itself reads never-published
-- and hidden products' main rows, their texts and photo rows, every photo's storage metadata, the collections' names, the
-- scene memberships, the products' internal pricing inputs (the custom price's reason, the inactive prices, the
-- activation id) and the rows' timestamps. Only the application filtered them.
--
-- This file withdraws all of it and gives the login eight views instead, each a projection of exactly the rows and
-- columns that the public reads use (src/cms/storefront-reader.ts readPublicCatalog and the public media statement of
-- src/server/modules/jewelry-media/eligibility.ts; the storefront reaches them through src/cms/storefront-pool.ts, which
-- names a view wherever those statements name its base table). The views run with their owner's rights (the installer,
-- who owns the tables) and are security barriers, so a condition the login adds cannot see a row the view leaves out. The
-- login keeps no privilege on any base table. The Manager, its owner roles and every base table are unchanged: no row
-- level security, no policy.
--
-- The rows: the published main rows (`_status = 'published'`; Payload's draft model keeps a published product's later
-- unpublished edits in _jewelry_products_v, which the login has never read), their French and Arabic texts, the one photo
-- of each published product that the public may receive (its owned primary photo, first stored row, no storage
-- prefix or key) and that photo's row, the collections those products name, every scene, the store currency and settings.
--
-- The selling price: a view column cannot be public for one row and private for another, so the products view hands over
-- the price on sale, never its inputs. `price_minor` is the active price by the profile's port of
-- domain/active-price.ts (djs_editor_lifecycle_active_price, 05-010-lifecycle.sql, the rule publication applies; written
-- out in the view, below), and `pricing_method` is 'fixed'. The custom price's reason, the inactive prices and the activation are NULL. The statements
-- are unchanged; the application's own price rule then reads a fixed price, the same amount.
--
-- Files 00 to 13 are unchanged, so an installed profile of 14 files is exactly the profile before this file: its ledger
-- lacks position 14, and the verifier, the installer and the storefront's start-up refuse it. Upgrading such a database is
-- a separate procedure; this file's guard accepts exactly that ledger, so the procedure can be this file.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 14 of the profile).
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
    RAISE EXCEPTION 'V3 install: 14-storefront-confidentiality.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql' THEN
    RAISE EXCEPTION 'V3 install: 14-storefront-confidentiality.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

-- 1. Nothing of the ten tables stays with the storefront (00-roles.sql granted SELECT on each).
REVOKE ALL ON public.jewelry_products, public.jewelry_products_locales, public.jewelry_products_images, public.jewelry_media,
  public.jewelry_scenes, public.jewelry_scenes_rels, public.jewelry_collections, public.jewelry_collections_locales,
  public.store_currency, public.store_settings FROM djs_v3_storefront;

-- 2. The public projections. Each column a public statement reads, and nothing else; each named for the base relation
--    it stands for (storefront-pool.ts V3_STOREFRONT_VIEWS).

-- Published products. Not here: the custom price's reason, the inactive prices, the activation, the timestamps.
-- `price_minor` is the profile's rule djs_editor_lifecycle_active_price (05-010-lifecycle.sql), written out: its body,
-- its parameters replaced by this row's columns, calling the same two helpers (tests/integration/v3-storefront.test.ts
-- checks that the view's price equals the function's for every published product). The function itself costs about
-- 37 µs per call (nested SQL functions with SET clauses, prepared again at each call), and a view evaluates it on
-- every published row for each page the reader asks.
CREATE VIEW public.djs_v3_storefront_products WITH (security_barrier = true) AS
SELECT p.id, p.stable_id, p.slug, p.collection_id, p.scene_id, p.scene_order, p.primary_media_id, p.currency, p._status,
  'fixed'::public.enum_jewelry_products_pricing_method AS pricing_method,
  CASE coalesce(p.pricing_method::pg_catalog.text, 'fixed')
    WHEN 'calculated' THEN CASE WHEN p.calculated_activation_id > 0 AND public.djs_editor_lifecycle_amount(p.calculated_price_minor) THEN p.calculated_price_minor END
    WHEN 'fixed' THEN CASE WHEN public.djs_editor_lifecycle_amount(p.price_minor) THEN p.price_minor END
    WHEN 'custom' THEN CASE WHEN public.djs_editor_lifecycle_amount(p.price_minor) AND p.custom_price_reason IS NOT NULL AND public.djs_editor_lifecycle_trim(p.custom_price_reason) <> ''
      AND public.djs_editor_lifecycle_amount(p.custom_price_minor) THEN p.custom_price_minor END
  END AS price_minor,
  NULL::pg_catalog.numeric AS custom_price_minor,
  NULL::pg_catalog.varchar AS custom_price_reason,
  NULL::pg_catalog.numeric AS calculated_price_minor,
  NULL::pg_catalog.int4 AS calculated_activation_id
FROM public.jewelry_products p
WHERE p._status = 'published'
-- The reader pages by id (ORDER BY id LIMIT/OFFSET): a security-barrier view is planned on its own, so without its own
-- order every page would join and sort every published row before the limit. Ordered here, PostgreSQL reads by the key.
ORDER BY p.id;

-- The French and Arabic name and description of published products.
CREATE VIEW public.djs_v3_storefront_product_locales WITH (security_barrier = true) AS
SELECT l._parent_id, l._locale, l.name, l.description
FROM public.jewelry_products_locales l
WHERE l._locale IN ('fr', 'ar')
  AND EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p.id = l._parent_id AND p._status = 'published');

-- The photos the public may receive: the storefront's public photo rule
-- (public-eligibility.ts servesPublicly and firstStoredPhoto, delivery-rules.ts deliverableMedia) as far as it concerns the
-- photo, its row and its storage:
--   - a published product names it as its primary photo and owns it;
--   - it is that product's first stored photo row (by position, then row id) and no other row shares that first position
--     (the storefront refuses to choose between two first rows);
--   - it has no storage prefix or object key: delivery refuses such a row (an unsupported storage), so it is not public, and
--     the two fields are never handed over (they are NULL here for every row).
-- A photo another product names too stays public through its owner (the Manager refuses a second product: product-photo-owned).
-- Not repeated here: the product's selling price and text completeness (names, descriptions and alt texts after JavaScript
-- trim, the public reference and slug forms), which the database's publication rules (05-010
-- djs_editor_lifecycle_publication_rules) check at every publication and the application checks again; only a privileged
-- writer can publish around them. (Evaluating the price rule here for every photo of every page was measured too costly.)
CREATE VIEW public.djs_v3_storefront_media WITH (security_barrier = true) AS
SELECT m.id, m.owner_product_id, m.filename, m.mime_type, NULL::pg_catalog.varchar AS prefix, NULL::pg_catalog.varchar AS _objectkey, m.width, m.height
FROM public.jewelry_media m
WHERE coalesce(m.prefix, '') = '' AND coalesce(m._objectkey, '') = ''
  AND EXISTS (SELECT 1 FROM public.jewelry_products p
    WHERE p.id = m.owner_product_id AND p.primary_media_id = m.id AND p._status = 'published'
      AND (SELECT i.media_id FROM public.jewelry_products_images i WHERE i._parent_id = p.id ORDER BY i._order, i.id LIMIT 1) = m.id
      AND (SELECT pg_catalog.count(*) FROM public.jewelry_products_images i WHERE i._parent_id = p.id
           AND i._order = (SELECT pg_catalog.min(f._order) FROM public.jewelry_products_images f WHERE f._parent_id = p.id)) = 1)
ORDER BY m.id; -- paged by id, as the products view

-- The one photo row the public reads: each such product's first stored row, whose photo is in the media view, with
-- its two descriptions. Not here: the product's other photo rows (their photos and descriptions) and the row id (NULL; the
-- statements only order by it). The media check is a scalar subquery kept apart by its LIMIT, so PostgreSQL hands the
-- photo and product keys to the security-barrier media view as index conditions (an EXISTS would become a join, which a
-- barrier view cannot take: it would read the whole view for every row).
CREATE VIEW public.djs_v3_storefront_product_images WITH (security_barrier = true) AS
SELECT i._parent_id, i._order, NULL::pg_catalog.varchar AS id, i.media_id, i.alt_fr, i.alt_ar
FROM public.jewelry_products_images i
WHERE (SELECT true FROM public.djs_v3_storefront_media m WHERE m.id = i.media_id AND m.owner_product_id = i._parent_id LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM public.jewelry_products_images f WHERE f._parent_id = i._parent_id AND (f._order, f.id) < (i._order, i.id));

-- The scenes: public navigation, every row; their keys only.
CREATE VIEW public.djs_v3_storefront_scenes WITH (security_barrier = true) AS
SELECT s.id, s.scene_key
FROM public.jewelry_scenes s;

-- Collections are internal: only the key of a collection a published product names (the catalogue's collectionIds); never
-- a name (jewelry_collections_locales), a status or a collection no published product uses.
CREATE VIEW public.djs_v3_storefront_collections WITH (security_barrier = true) AS
SELECT c.id, c.stable_id
FROM public.jewelry_collections c
WHERE EXISTS (SELECT 1 FROM public.jewelry_products p WHERE p._status = 'published' AND p.collection_id = c.id);

-- The store currency (the singleton row; its id orders the statements).
CREATE VIEW public.djs_v3_storefront_currency WITH (security_barrier = true) AS
SELECT c.id, c.currency
FROM public.store_currency c;

-- The store settings (every value is public storefront information; the revision is the record check of
-- store/settings.ts storeSettingsFromRows).
CREATE VIEW public.djs_v3_storefront_settings WITH (security_barrier = true) AS
SELECT s.id, s.name_fr, s.name_ar, s.whatsapp, s.enquiry_email, s.appointment_url, s.revision
FROM public.store_settings s;

REVOKE ALL ON public.djs_v3_storefront_products, public.djs_v3_storefront_product_locales, public.djs_v3_storefront_product_images,
  public.djs_v3_storefront_media, public.djs_v3_storefront_scenes, public.djs_v3_storefront_collections, public.djs_v3_storefront_currency,
  public.djs_v3_storefront_settings FROM PUBLIC;
GRANT SELECT ON public.djs_v3_storefront_products, public.djs_v3_storefront_product_locales, public.djs_v3_storefront_product_images,
  public.djs_v3_storefront_media, public.djs_v3_storefront_scenes, public.djs_v3_storefront_collections, public.djs_v3_storefront_currency,
  public.djs_v3_storefront_settings TO djs_v3_storefront;

-- 3. A function in a view runs with the reader's own EXECUTE privilege: the products view's price calls the two
--    JavaScript-semantics helpers of 05-010-lifecycle.sql. Both are IMMUTABLE SQL functions of their argument (no table, not
--    SECURITY DEFINER), owned by the installer.
GRANT EXECUTE ON FUNCTION public.djs_editor_lifecycle_amount(numeric), public.djs_editor_lifecycle_trim(text) TO djs_v3_storefront;

-- 4. The file checks its own result: the storefront reads no base table or column, and exactly these eight views.
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND c.relkind IN ('r', 'p', 'f', 'm', 'v')
               AND NOT (n.nspname = 'public' AND c.relkind = 'v' AND c.relname IN ('djs_v3_storefront_products', 'djs_v3_storefront_product_locales',
                 'djs_v3_storefront_product_images', 'djs_v3_storefront_media', 'djs_v3_storefront_scenes', 'djs_v3_storefront_collections',
                 'djs_v3_storefront_currency', 'djs_v3_storefront_settings'))
               AND (pg_catalog.has_table_privilege('djs_v3_storefront', c.oid, 'SELECT')
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                               AND pg_catalog.has_column_privilege('djs_v3_storefront', c.oid, a.attnum, 'SELECT')))) THEN
    RAISE EXCEPTION 'V3 install: djs_v3_storefront can still read a base table or column (S1)';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (14, '14-storefront-confidentiality.sql');
COMMIT;
