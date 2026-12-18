-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The native draft save (text fields and photo changes of existing library
-- media) and the atomic collection move, as writer definer functions owned by
-- djs_product_editor. Ported from TypeScript reference implementations of the
-- draft save, its photo changes and the collection move, which defined the
-- expected behaviour.
--
-- V2 applied this file as its SUPERUSER administrator, after
-- 001-product-editor.sql, on a marked disposable test database or on a
-- database the operator confirmed by name; here the install guard below
-- confirms the target. Never on a shared or developer database.
--
-- Callable functions (owned by djs_product_editor, SECURITY DEFINER, EXECUTE
-- for djs_v205_writer only):
-- - djs_product_draft_photo_files: read-only. Authority, then 207209, then the
--   draft save's own checks up to its photo rules, without any lock or write;
--   answers the stored file names of the photos new to the product that the
--   save will check, in list order, and stops where the save will refuse. No
--   rows for a replay, a reused key, a stale revision or an earlier refusal:
--   the save answers those. The writer checks those files (5 s budget for all
--   of them) while this transaction holds 207209, then calls the save in the
--   same transaction with the sha256 of each file name it found.
--   The save's begin re-authorizes: it re-takes FOR SHARE on the owner and
--   session rows this transaction already holds (never a wait; expires_at is
--   checked again, which fails closed).
-- - djs_product_save_draft: the save. begin (revision and receipt) first; the route's checks
--   and the hook's rules in Payload's order; the product's edit locks; the
--   photo change: the new photos' edit locks, then their media rows FOR UPDATE
--   in ascending id order, then per new photo in list order: row and
--   file name, deletion journal, the writer's confirmation of that very file
--   name, free-or-own ownership; the French version (primary photo = first
--   row), the claims, the scene orders, the Arabic version; complete.
-- - djs_product_move_to_collection: one transaction for the batch. One begin
--   per product in ascending id order, each with its own operation id: the
--   lowest product's is the envelope id itself, the others' are derived from
--   it (djs_editor_dm_members); every member's fingerprint covers the whole
--   batch (target, every product with its expected revision). The service's
--   checks in the request's order; one write per moved product in ascending
--   order: a draft gets one version; a published product (no pending draft) is
--   published again into the target (moveProductsToCollection's
--   `payload.update({ draft: false, data: { collection, _status: 'published' } })`:
--   010-lifecycle.sql djs_editor_lifecycle_publication, with its rules and row
--   effects); one complete per product, "wrote nothing" for a product already
--   in the target. This file therefore needs 010-lifecycle.sql applied first.
-- - djs_product_move_receipts: the owner-only receipt lookup of a move, given the
--   whole original request: what a retry of that request would find, without
--   writing (every member found, none found, or key reused).
-- Every callable function refuses an operation id that is not a UUID v4
-- (DJ001), as the writer's envelope check does.
--
-- Invoker helpers (`djs_editor_dm_*`, administrator-owned, EXECUTE for
-- djs_product_editor only) hold the shared steps.
--
-- Privileges of djs_product_editor added here (column level; the triggers on
-- the written tables run with the editor's rights unless SECURITY DEFINER):
-- | table                               | SELECT                                                 | write                                   | why |
-- |-------------------------------------|--------------------------------------------------------|-----------------------------------------|-----|
-- | jewelry_products                    | every column (17)                                      | —                                       | merge base, route checks, references, scene order |
-- | jewelry_products_locales            | id, _parent_id, _locale, name, description             | —                                       | locale copies from the main row |
-- | jewelry_products_images             | id, _order, _parent_id, media_id, alt_fr, alt_ar       | —                                       | image copies, references |
-- | _jewelry_products_v                 | every column read (21, not snapshot/published_locale) | INSERT (the 22 written), UPDATE (latest)| versions, latest flags |
-- | _jewelry_products_v_locales         | id, _parent_id, _locale, version_name, version_description | INSERT (same four but id)          | version locales |
-- | _jewelry_products_v_version_images  | id, _order, _parent_id, media_id, alt_fr, alt_ar, _uuid| INSERT (all but id)                     | version images |
-- | their three id sequences            | —                                                      | USAGE                                   | the inserts |
-- | jewelry_collections                 | id, _status                                            | —                                       | parent and target checks |
-- | jewelry_scenes                      | id                                                     | UPDATE (updated_at)                     | scene synchronization |
-- | jewelry_scenes_rels (+ id sequence) | parent_id, path                                        | DELETE; INSERT (order, parent_id, path, jewelry_products_id); USAGE | scene order rows |
-- | store_currency                      | id, currency                                           | —                                       | store currency; djs_currency_price_guard trigger |
-- | calculated_price_activations        | id, product_id, approval_id, amount_minor              | —                                       | djs_calc_price_guard trigger on a calculated version |
-- | payload_locked_documents            | id                                                     | DELETE                                  | /admin edit locks (rels cascade as owner) |
-- | payload_locked_documents_rels       | parent_id, path, jewelry_products_id, jewelry_media_id, jewelry_scenes_id | —                    | edit locks of a product, photo, scene |
-- | jewelry_media                       | id, filename, owner_product_id, prefix, _objectkey     | UPDATE (owner_product_id, updated_at)   | row locks (FOR UPDATE), checks, claims |
-- | payload_kv                          | key                                                    | —                                       | deletion journal |
-- Triggers checked (\dS): _jewelry_products_v has djs_calc_price_guard and
-- djs_currency_price_guard (invoker, rows; read store_currency and, for a
-- calculated version, calculated_price_activations), djs_currency_lock
-- (invoker, 207209 and the 5 s cap) and the revision triggers
-- (definer); the version locale and image tables have djs_product_revision_lock
-- (invoker, no table) and the revision triggers (definer). jewelry_media,
-- jewelry_scenes, jewelry_scenes_rels and payload_locked_documents have none.
-- Foreign-key checks and the edit locks' cascade run as the tables' owner.
-- No grant here touches users, sessions, revisions, the epoch, receipts,
-- jewelry_products INSERT or its sequence (djs_editor_verify checks).
--
-- Refusals: djs_editor_refuse only. DJ006 reasons are the reference's
-- (product-photo-*, product-changed, product-parent-unavailable, the hook's
-- rules, collection-move-*). No value, slug, text or file name reaches an
-- error; file names reach only the writer, in the answer of
-- djs_product_draft_photo_files.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 6 of the profile).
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
    RAISE EXCEPTION 'V3 install: 06-020-draft-move.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql' THEN
    RAISE EXCEPTION 'V3 install: 06-020-draft-move.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

GRANT SELECT (id, stable_id, slug, collection_id, scene_id, scene_order, primary_media_id, price_minor, currency, updated_at, created_at, _status,
  pricing_method, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id) ON public.jewelry_products TO djs_product_editor;
GRANT SELECT (id, _parent_id, _locale, name, description) ON public.jewelry_products_locales TO djs_product_editor;
GRANT SELECT (id, _order, _parent_id, media_id, alt_fr, alt_ar) ON public.jewelry_products_images TO djs_product_editor;
GRANT SELECT (id, parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order, version_primary_media_id,
  version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, latest,
  version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor, version_calculated_activation_id),
  INSERT (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order, version_primary_media_id,
  version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, snapshot, published_locale, latest,
  version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor, version_calculated_activation_id),
  UPDATE (latest) ON public._jewelry_products_v TO djs_product_editor;
GRANT SELECT (id, _parent_id, _locale, version_name, version_description), INSERT (_parent_id, _locale, version_name, version_description)
  ON public._jewelry_products_v_locales TO djs_product_editor;
GRANT SELECT (id, _order, _parent_id, media_id, alt_fr, alt_ar, _uuid), INSERT (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
  ON public._jewelry_products_v_version_images TO djs_product_editor;
GRANT USAGE ON SEQUENCE public._jewelry_products_v_id_seq, public._jewelry_products_v_locales_id_seq, public._jewelry_products_v_version_images_id_seq,
  public.jewelry_scenes_rels_id_seq TO djs_product_editor;
GRANT SELECT (id, _status) ON public.jewelry_collections TO djs_product_editor;
GRANT SELECT (id), UPDATE (updated_at) ON public.jewelry_scenes TO djs_product_editor;
GRANT SELECT (parent_id, path), DELETE, INSERT ("order", parent_id, path, jewelry_products_id) ON public.jewelry_scenes_rels TO djs_product_editor;
GRANT SELECT (id, currency) ON public.store_currency TO djs_product_editor;
GRANT SELECT (id, product_id, approval_id, amount_minor) ON public.calculated_price_activations TO djs_product_editor;
GRANT SELECT (id), DELETE ON public.payload_locked_documents TO djs_product_editor;
GRANT SELECT (parent_id, path, jewelry_products_id, jewelry_media_id, jewelry_scenes_id) ON public.payload_locked_documents_rels TO djs_product_editor;
GRANT SELECT (id, filename, owner_product_id, prefix, _objectkey), UPDATE (owner_product_id, updated_at) ON public.jewelry_media TO djs_product_editor;
GRANT SELECT (key) ON public.payload_kv TO djs_product_editor;

-- ---------------------------------------------------------------------------
-- Helpers (invoker rights).

-- JavaScript's String.prototype.trim: WhiteSpace and LineTerminator code points at both ends.
CREATE FUNCTION public.djs_editor_dm_trim(p pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.regexp_replace(p,
    '^[\u0009-\u000d    -     　﻿]+|[\u0009-\u000d    -     　﻿]+$',
    '', 'g')
$fn$;

-- JavaScript's String length: UTF-16 code units (a code point above U+FFFF counts twice).
CREATE FUNCTION public.djs_editor_dm_length(p pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.length(p) + pg_catalog.length(pg_catalog.regexp_replace(p, '[^\U00010000-\U0010ffff]', '', 'g'))
$fn$;

-- Number.isSafeInteger(Number(<numeric text>)) and > 0, as the hook reads a numeric (drizzle's number mode).
CREATE FUNCTION public.djs_editor_dm_positive(p pg_catalog.numeric) RETURNS pg_catalog.bool
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT p <> 'NaN'::pg_catalog.numeric AND p::pg_catalog.float8 >= 1 AND p::pg_catalog.float8 <= 9007199254740991
    AND p::pg_catalog.float8 = pg_catalog.trunc(p::pg_catalog.float8)
$fn$;

-- The hook's draft rules (the reference's draftSaveRefusal) on merged values: the reason, or NULL.
-- p_slug, p_currency, p_method, p_custom, p_reason, p_price: the merged value (written, else the base's);
-- p_base_*: the merge base's; p_store: the store currency as read.
CREATE FUNCTION public.djs_editor_dm_rule(p_slug pg_catalog.text, p_currency pg_catalog.text, p_method pg_catalog.text, p_custom pg_catalog.numeric,
  p_reason pg_catalog.text, p_price pg_catalog.numeric, p_base_price pg_catalog.numeric, p_base_custom pg_catalog.numeric, p_base_currency pg_catalog.text,
  p_base_method pg_catalog.text, p_store pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN RETURN 'product-slug-format'; END IF;
  IF p_store IS NULL OR p_store NOT IN ('EUR', 'USD', 'AED', 'DZD') THEN RETURN 'product-store-currency-unavailable'; END IF;
  IF p_currency IS NOT NULL AND p_currency <> p_store THEN RETURN 'product-currency-mismatch'; END IF;
  IF (p_base_price IS NOT NULL OR p_base_custom IS NOT NULL) AND p_base_currency IS DISTINCT FROM p_store THEN RETURN 'product-stored-currency-mismatch'; END IF;
  IF p_method = 'calculated' AND COALESCE(p_base_method, 'fixed') <> 'calculated' THEN RETURN 'product-calculated-fields-refused'; END IF;
  IF p_method IS NULL OR p_method NOT IN ('fixed', 'custom', 'calculated') THEN RETURN 'product-pricing-method-invalid'; END IF;
  IF p_reason IS NOT NULL AND public.djs_editor_dm_length(p_reason) > 2000 THEN RETURN 'product-custom-reason-too-long'; END IF;
  IF p_custom IS NOT NULL AND NOT public.djs_editor_dm_positive(p_custom) THEN RETURN 'product-custom-price-invalid'; END IF;
  IF p_custom IS NOT NULL AND (p_reason IS NULL OR public.djs_editor_dm_trim(p_reason) = '') THEN RETURN 'product-custom-reason-required'; END IF;
  IF p_price IS NOT NULL AND NOT public.djs_editor_dm_positive(p_price) THEN RETURN 'product-price-invalid'; END IF;
  RETURN NULL;
END
$fn$;

-- The next timestamp of an operation's clock: the database clock at millisecond precision (Payload's), strictly after
-- the previous reading and after the floor the caller raised (operationClock in catalog-writes/shared.ts).
CREATE FUNCTION public.djs_editor_dm_tick(p_last pg_catalog.timestamptz) RETURNS pg_catalog.timestamptz
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT GREATEST(pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()), p_last + interval '1 millisecond')
$fn$;

-- A new array row id as Payload's baseIDField makes one: a 24-hex ObjectId (4-byte seconds, then 8 random bytes).
CREATE FUNCTION public.djs_editor_dm_object_id() RETURNS pg_catalog.text
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.right(pg_catalog.lpad(pg_catalog.to_hex(pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()))::pg_catalog.int8), 8, '0'), 8)
    || pg_catalog.substr(s.h, 1, 12) || pg_catalog.substr(s.h, 14, 3) || pg_catalog.substr(s.h, 18, 1)
  FROM (SELECT pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '') AS h) s
$fn$;

-- A UUID version 4, as the writer's envelope check (UUID_V4 in product-operations.ts). The callable functions refuse any
-- other operation id (defence in depth); the derived member ids of a move stay internal.
CREATE FUNCTION public.djs_editor_dm_v4(p_operation pg_catalog.uuid) RETURNS pg_catalog.bool
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT p_operation IS NOT NULL AND p_operation::pg_catalog.text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
$fn$;

-- A derived operation id of a collection move's product: sha256 of the envelope id and the product id, as a version 8
-- UUID, so a retry of the same request derives the same ids, and no client can send one as an envelope id (v4 only).
CREATE FUNCTION public.djs_editor_dm_member(p_operation pg_catalog.uuid, p_product pg_catalog.int4) RETURNS pg_catalog.uuid
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT (pg_catalog.substr(s.h, 1, 12) || '8' || pg_catalog.substr(s.h, 14, 3)
    || pg_catalog.substr('89ab', ((pg_catalog.strpos('0123456789abcdef', pg_catalog.substr(s.h, 17, 1)) - 1) & 3) + 1, 1)
    || pg_catalog.substr(s.h, 18, 15))::pg_catalog.uuid
  FROM (SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('napi-09e:collection-move:' || p_operation::pg_catalog.text || ':' || p_product::pg_catalog.text, 'UTF8')), 'hex') AS h) s
$fn$;

-- The operation ids of a collection move's products (p_sorted ascending, as their begins run): the lowest product's is
-- the envelope id itself, so the envelope holds a receipt under (owner, envelope) like any other operation id (so the
-- envelope reused for another set, target, revisions or kind meets it and is refused as reused, and
-- product.operationReceipt finds the move); every other product's is djs_editor_dm_member(envelope, product).
-- The begin marker of each id is a 32-bit hashtext: for 100 products, about one batch in a million has two members with
-- one hash, and its begin refuses the second (DJ001, a 400 on every retry of that envelope and set; a new envelope
-- recovers). A collision never admits a key.
CREATE FUNCTION public.djs_editor_dm_members(p_operation pg_catalog.uuid, p_sorted pg_catalog.int4[]) RETURNS pg_catalog.uuid[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.array_agg(CASE WHEN t.n = 1 THEN p_operation ELSE public.djs_editor_dm_member(p_operation, t.p) END ORDER BY t.n)
  FROM pg_catalog.unnest(p_sorted) WITH ORDINALITY AS t(p, n)
$fn$;

-- The canonical request of a move, in every member's fingerprint: the target and every product with its expected
-- revision, ascending. A retry must be the same request; any other use of a member's id is a reused key.
CREATE FUNCTION public.djs_editor_dm_move_request(p_collection pg_catalog.int4, p_sorted pg_catalog.int4[], p_sorted_rev pg_catalog.text[]) RETURNS pg_catalog.jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.jsonb_build_object('collection', p_collection, 'items', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.p, t.r) ORDER BY t.n)
    FROM ROWS FROM (pg_catalog.unnest(p_sorted), pg_catalog.unnest(p_sorted_rev)) WITH ORDINALITY AS t(p, r, n)))
$fn$;

-- The merge base of one locale save (Payload's saveVersion): the version flagged latest with the greatest updated_at,
-- else the main row. `finite`: Payload's date transform throws on an infinite timestamp of the base.
CREATE FUNCTION public.djs_editor_dm_base(p_product pg_catalog.int4, OUT found_base pg_catalog.bool, OUT version_id pg_catalog.int4,
  OUT stable_id pg_catalog.text, OUT slug pg_catalog.text, OUT currency pg_catalog.text, OUT price pg_catalog.numeric, OUT method pg_catalog.text,
  OUT custom pg_catalog.numeric, OUT reason pg_catalog.text, OUT scene pg_catalog.int4, OUT finite pg_catalog.bool)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  SELECT v.id, v.version_stable_id, v.version_slug, v.version_currency::pg_catalog.text, v.version_price_minor, v.version_pricing_method::pg_catalog.text,
    v.version_custom_price_minor, v.version_custom_price_reason, v.version_scene_id,
    (pg_catalog.isfinite(v.updated_at) AND pg_catalog.isfinite(v.created_at) AND COALESCE(pg_catalog.isfinite(v.version_updated_at), true)
      AND COALESCE(pg_catalog.isfinite(v.version_created_at), true))
  INTO version_id, stable_id, slug, currency, price, method, custom, reason, scene, finite
  FROM public._jewelry_products_v v WHERE v.parent_id = p_product AND v.latest = true ORDER BY v.updated_at DESC, v.created_at DESC, v.id DESC LIMIT 1;
  IF FOUND THEN
    found_base := true;
    RETURN;
  END IF;
  SELECT NULL::pg_catalog.int4, m.stable_id, m.slug, m.currency::pg_catalog.text, m.price_minor, m.pricing_method::pg_catalog.text, m.custom_price_minor,
    m.custom_price_reason, m.scene_id, (pg_catalog.isfinite(m.updated_at) AND pg_catalog.isfinite(m.created_at))
  INTO version_id, stable_id, slug, currency, price, method, custom, reason, scene, finite
  FROM public.jewelry_products m WHERE m.id = p_product;
  found_base := FOUND;
END
$fn$;

-- The newest updated_at the product holds (main row and versions), for the clock floor; `finite` false when any is infinite.
CREATE FUNCTION public.djs_editor_dm_newest(p_product pg_catalog.int4, OUT newest pg_catalog.timestamptz, OUT finite pg_catalog.bool)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.max(s.t), pg_catalog.bool_and(pg_catalog.isfinite(s.t)) FROM (
    SELECT m.updated_at AS t FROM public.jewelry_products m WHERE m.id = p_product
    UNION ALL SELECT v.updated_at FROM public._jewelry_products_v v WHERE v.parent_id = p_product) s
$fn$;

-- checkDocumentLockStatus in each payload.update of the product: its /admin edit locks (their relation rows cascade).
CREATE FUNCTION public.djs_editor_dm_unlock_product(p_product pg_catalog.int4) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  DELETE FROM public.payload_locked_documents d WHERE d.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_products_id = p_product)
$fn$;

-- The same for a photo's media document (sent for each photo new to the product, before any photo row lock).
CREATE FUNCTION public.djs_editor_dm_unlock_media(p_media pg_catalog.int4) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  DELETE FROM public.payload_locked_documents d WHERE d.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_media_id = p_media)
$fn$;

-- isPhotoReferenced: another product's main row or version uses the photo (primary or image row). `id <>` for main
-- rows, `parent_id IS DISTINCT FROM` for versions (drizzle's not_equals), as readPhotoReferences places
-- (src/server/modules/jewelry-media/library.ts).
CREATE FUNCTION public.djs_editor_dm_referenced(p_media pg_catalog.int4, p_product pg_catalog.int4) RETURNS pg_catalog.bool
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.jewelry_products m WHERE m.primary_media_id = p_media AND m.id <> p_product)
    OR EXISTS (SELECT 1 FROM public.jewelry_products_images i JOIN public.jewelry_products m ON m.id = i._parent_id WHERE i.media_id = p_media AND m.id <> p_product)
    OR EXISTS (SELECT 1 FROM public._jewelry_products_v v WHERE v.version_primary_media_id = p_media AND v.parent_id IS DISTINCT FROM p_product)
    OR EXISTS (SELECT 1 FROM public._jewelry_products_v_version_images i JOIN public._jewelry_products_v v ON v.id = i._parent_id
      WHERE i.media_id = p_media AND v.parent_id IS DISTINCT FROM p_product)
$fn$;

-- syncScene (the reference's scene synchronization): the scene's published products (main rows, at most 1000,
-- `-createdAt`), ordered by sceneOrder (NULL as 0, as a double) then slug (stable on the find's order), its edit locks
-- removed, its main row touched, its orderedProducts rows rewritten 1…n. Slugs of published products follow the slug
-- rule ([a-z0-9-]), for which the "C" order is localeCompare's. Call it only while holding 207209.
CREATE FUNCTION public.djs_editor_dm_scene(p_scene pg_catalog.int4, p_stamp pg_catalog.timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_order pg_catalog.int4[];
BEGIN
  v_order := ARRAY(SELECT f.id FROM (
      SELECT p.id, p.slug, p.scene_order, pg_catalog.row_number() OVER (ORDER BY p.created_at DESC, p.id DESC) AS n
      FROM public.jewelry_products p WHERE p.scene_id = p_scene AND p._status = 'published' ORDER BY p.created_at DESC, p.id DESC LIMIT 1000) f
    ORDER BY COALESCE(f.scene_order, 0)::pg_catalog.float8, COALESCE(f.slug, 'null') COLLATE "C", f.n);
  DELETE FROM public.payload_locked_documents d WHERE d.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_scenes_id = p_scene);
  -- Payload's findByID of the scene throws when it is gone; a version naming it could not have been written.
  UPDATE public.jewelry_scenes s SET updated_at = p_stamp WHERE s.id = p_scene;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  DELETE FROM public.jewelry_scenes_rels r WHERE r.parent_id = p_scene AND r.path = 'orderedProducts';
  INSERT INTO public.jewelry_scenes_rels ("order", parent_id, path, jewelry_products_id)
  SELECT t.n::pg_catalog.int4, p_scene, 'orderedProducts', t.id FROM pg_catalog.unnest(v_order) WITH ORDINALITY AS t(id, n);
END
$fn$;

-- One payload.update({ draft: true, locale }) of the product (Payload's saveVersion): the version merged from the base
-- (p_base_version, or the main row when NULL), its locale rows, its image rows, `latest` cleared on older versions.
-- p_write: the draft save writes slug, scene, price, method, custom price and reason; the move writes none of them.
-- p_photos: 'base' copies the base's image rows (renumbered, row ids kept); 'as-sent' writes the given rows with new
-- row ids and copies the base's primary photo; 'changed' writes them and makes the first row the primary photo.
-- p_texts: false copies every locale row of the base (the move); true writes the French and Arabic texts given
-- (p_name_fr, p_description_fr, p_name_ar, p_description_ar), so the version holds the pair one request submitted (a
-- version must never pair one save's French with another save's Arabic), and copies the base's rows of any other
-- locale. The store-currency and calculated-price guards' refusals become the reference's reasons.
-- Returns the version id.
CREATE FUNCTION public.djs_editor_dm_version(p_product pg_catalog.int4, p_base_version pg_catalog.int4, p_stable pg_catalog.text, p_collection pg_catalog.int4,
  p_currency pg_catalog.text, p_stamp pg_catalog.timestamptz, p_write pg_catalog.bool, p_slug pg_catalog.text, p_scene pg_catalog.int4,
  p_price pg_catalog.numeric, p_method pg_catalog.text, p_custom pg_catalog.numeric, p_reason pg_catalog.text, p_photos pg_catalog.text,
  p_media pg_catalog.int4[], p_alt_fr pg_catalog.text[], p_alt_ar pg_catalog.text[], p_texts pg_catalog.bool, p_name_fr pg_catalog.text,
  p_description_fr pg_catalog.text, p_name_ar pg_catalog.text, p_description_ar pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_id pg_catalog.int4; v_constraint pg_catalog.text;
BEGIN
  IF p_texts IS NULL OR p_photos NOT IN ('base', 'as-sent', 'changed') OR (p_photos <> 'base' AND (p_media IS NULL OR p_alt_fr IS NULL OR p_alt_ar IS NULL)) THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF p_base_version IS NULL THEN
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at,
      snapshot, published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT p_product, p_stable, CASE WHEN p_write THEN p_slug ELSE m.slug END, p_collection, CASE WHEN p_write THEN p_scene ELSE m.scene_id END, m.scene_order,
      CASE WHEN p_photos = 'changed' THEN p_media[1] ELSE m.primary_media_id END,
      CASE WHEN p_write THEN p_price ELSE m.price_minor END, p_currency::public.enum__jewelry_products_v_version_currency, p_stamp, m.created_at, 'draft',
      p_stamp, p_stamp, NULL, NULL, true,
      (CASE WHEN p_write THEN p_method ELSE m.pricing_method::pg_catalog.text END)::public.enum__jewelry_products_v_version_pricing_method,
      CASE WHEN p_write THEN p_custom ELSE m.custom_price_minor END, CASE WHEN p_write THEN p_reason ELSE m.custom_price_reason END,
      m.calculated_price_minor, m.calculated_activation_id
    FROM public.jewelry_products m WHERE m.id = p_product
    RETURNING n.id INTO v_id;
  ELSE
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at,
      snapshot, published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT p_product, p_stable, CASE WHEN p_write THEN p_slug ELSE b.version_slug END, p_collection, CASE WHEN p_write THEN p_scene ELSE b.version_scene_id END,
      b.version_scene_order, CASE WHEN p_photos = 'changed' THEN p_media[1] ELSE b.version_primary_media_id END,
      CASE WHEN p_write THEN p_price ELSE b.version_price_minor END, p_currency::public.enum__jewelry_products_v_version_currency, p_stamp, b.version_created_at,
      'draft', p_stamp, p_stamp, NULL, NULL, true,
      (CASE WHEN p_write THEN p_method ELSE b.version_pricing_method::pg_catalog.text END)::public.enum__jewelry_products_v_version_pricing_method,
      CASE WHEN p_write THEN p_custom ELSE b.version_custom_price_minor END, CASE WHEN p_write THEN p_reason ELSE b.version_custom_price_reason END,
      b.version_calculated_price_minor, b.version_calculated_activation_id
    FROM public._jewelry_products_v b WHERE b.id = p_base_version AND b.parent_id = p_product
    RETURNING n.id INTO v_id;
  END IF;
  IF v_id IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF p_base_version IS NULL THEN
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.name, l.description, l._locale, v_id FROM public.jewelry_products_locales l
    WHERE l._parent_id = p_product AND (NOT p_texts OR l._locale::pg_catalog.text NOT IN ('fr', 'ar')) ORDER BY l.id;
  ELSE
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.version_name, l.version_description, l._locale, v_id FROM public._jewelry_products_v_locales l
    WHERE l._parent_id = p_base_version AND (NOT p_texts OR l._locale::pg_catalog.text NOT IN ('fr', 'ar')) ORDER BY l.id;
  END IF;
  IF p_texts THEN
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    VALUES (p_name_fr, p_description_fr, 'fr'::public._locales, v_id), (p_name_ar, p_description_ar, 'ar'::public._locales, v_id);
  END IF;
  IF p_photos <> 'base' THEN
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT t.n::pg_catalog.int4, v_id, t.m, t.f, t.a, public.djs_editor_dm_object_id()
    FROM ROWS FROM (pg_catalog.unnest(p_media), pg_catalog.unnest(p_alt_fr), pg_catalog.unnest(p_alt_ar)) WITH ORDINALITY AS t(m, f, a, n);
  ELSIF p_base_version IS NULL THEN
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_id, i.media_id, i.alt_fr, i.alt_ar, i.id
    FROM public.jewelry_products_images i WHERE i._parent_id = p_product;
  ELSE
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_id, i.media_id, i.alt_fr, i.alt_ar, COALESCE(NULLIF(i._uuid, ''), i.id::pg_catalog.text)
    FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_base_version;
  END IF;
  -- Cleared where it is not already false (Payload rewrites every older version; the stored values are the same).
  UPDATE public._jewelry_products_v o SET latest = false
  WHERE o.parent_id = p_product AND o.id <> v_id AND o.updated_at < p_stamp AND o.latest IS DISTINCT FROM false;
  RETURN v_id;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
  IF v_constraint = 'djs_currency_guard' THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-currency-or-price-refused');
  ELSIF v_constraint IN ('djs_calc_price_guard', 'djs_calc_price_publish') THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-calculated-price-refused');
  END IF;
  RAISE;
END
$fn$;

-- ---------------------------------------------------------------------------
-- The draft save, shared by its two callable functions. p_files_only: the read-only pass of
-- djs_product_draft_photo_files (the caller already holds the authority and 207209): no begin, no lock, no write; rows
-- ('file', list position, media, file name, last) for the photos new to the product, ending where the save refuses
-- (`last`: this photo is refused as owned after its file check). Otherwise the save: one row ('saved' or 'replayed').
-- p_media / p_alt_fr / p_alt_ar: the photo list as sent (NULL: no list, the base's image rows are kept).
-- p_checked_media / p_checked_files: the photos whose stored file the writer found, with the sha256 (hex) of the
-- file name it checked.
CREATE FUNCTION public.djs_editor_dm_save(p_files_only pg_catalog.bool, p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid,
  p_product pg_catalog.int4, p_expected_revision pg_catalog.text, p_slug pg_catalog.text, p_name_fr pg_catalog.text, p_description_fr pg_catalog.text,
  p_name_ar pg_catalog.text, p_description_ar pg_catalog.text, p_collection pg_catalog.int4, p_scene pg_catalog.int4, p_price pg_catalog.numeric,
  p_method pg_catalog.text, p_custom pg_catalog.numeric, p_reason pg_catalog.text, p_currency pg_catalog.text, p_expected_updated_at pg_catalog.text,
  p_expected_activation pg_catalog.text, p_media pg_catalog.int4[], p_alt_fr pg_catalog.text[], p_alt_ar pg_catalog.text[],
  p_checked_media pg_catalog.int4[], p_checked_files pg_catalog.text[])
RETURNS TABLE(o_kind pg_catalog.text, o_position pg_catalog.int4, o_media pg_catalog.int4, o_filename pg_catalog.text, o_last pg_catalog.bool,
  o_revision pg_catalog.text, o_updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_request pg_catalog.jsonb; v_fp pg_catalog.text; v_begin record; v_complete record; v_latest record; v_base record; v_ar record; v_newest record;
  v_store pg_catalog.text; v_refusal pg_catalog.text; v_stable pg_catalog.text; v_clock pg_catalog.timestamptz := '-infinity';
  v_stamp pg_catalog.timestamptz; v_fr pg_catalog.int4; v_ar_version pg_catalog.int4;
  v_photos pg_catalog.text := 'base'; v_saved_media pg_catalog.int4[]; v_saved_fr pg_catalog.text[]; v_saved_ar pg_catalog.text[];
  v_list_fr pg_catalog.text[]; v_list_ar pg_catalog.text[]; v_fresh pg_catalog.int4[] := '{}'; v_fresh_at pg_catalog.int4[] := '{}';
  v_ascending pg_catalog.int4[] := '{}'; v_found pg_catalog.bool[] := '{}'; v_file pg_catalog.text[] := '{}'; v_holder pg_catalog.int4[] := '{}';
  v_storage pg_catalog.bool[] := '{}'; v_media record; v_id pg_catalog.int4; v_k pg_catalog.int4; v_i pg_catalog.int4; v_free pg_catalog.bool;
BEGIN
  -- The writer's strict parse already refused these; checked again, before anything else.
  IF p_slug IS NULL OR p_name_fr IS NULL OR p_description_fr IS NULL OR p_name_ar IS NULL OR p_description_ar IS NULL OR p_reason IS NULL
     OR p_method IS NULL OR p_method NOT IN ('fixed', 'custom', 'calculated') OR p_currency IS NULL OR p_currency NOT IN ('EUR', 'USD', 'AED', 'DZD')
     OR (p_collection IS NOT NULL AND p_collection <= 0) OR (p_scene IS NOT NULL AND p_scene <= 0)
     OR (p_price IS NOT NULL AND (p_price = 'NaN'::pg_catalog.numeric OR p_price::pg_catalog.float8 IN ('Infinity', '-Infinity')))
     OR (p_custom IS NOT NULL AND (p_custom = 'NaN'::pg_catalog.numeric OR p_custom::pg_catalog.float8 IN ('Infinity', '-Infinity')))
     OR (p_expected_updated_at IS NOT NULL AND p_expected_updated_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$')
     OR ((p_media IS NULL) <> (p_alt_fr IS NULL) OR (p_media IS NULL) <> (p_alt_ar IS NULL))
     OR (p_media IS NOT NULL AND (pg_catalog.array_ndims(p_media) > 1 OR pg_catalog.array_ndims(p_alt_fr) > 1 OR pg_catalog.array_ndims(p_alt_ar) > 1
       OR pg_catalog.cardinality(p_media) <> pg_catalog.cardinality(p_alt_fr) OR pg_catalog.cardinality(p_media) <> pg_catalog.cardinality(p_alt_ar)
       OR pg_catalog.array_position(p_media, NULL) IS NOT NULL OR pg_catalog.array_position(p_alt_fr, NULL) IS NOT NULL
       OR pg_catalog.array_position(p_alt_ar, NULL) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_media) x WHERE x <= 0)))
     OR ((p_checked_media IS NULL) <> (p_checked_files IS NULL))
     OR (p_checked_media IS NOT NULL AND (pg_catalog.array_ndims(p_checked_media) > 1 OR pg_catalog.cardinality(p_checked_media) <> pg_catalog.cardinality(p_checked_files)
       OR pg_catalog.array_position(p_checked_media, NULL) IS NOT NULL OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_checked_files) f WHERE f IS NULL OR f !~ '^[0-9a-f]{64}$'))) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;

  IF p_files_only THEN
    -- The caller holds the authority and 207209. A replay, a reused key, a missing product or a stale revision: the
    -- save answers it, and needs no file.
    IF EXISTS (SELECT 1 FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation)
       OR public.djs_editor_revision(p_product) IS DISTINCT FROM p_expected_revision THEN
      RETURN;
    END IF;
  ELSE
    -- The canonical request: every field the save reads, the photo list as sent. A retry must be the same request.
    v_request := pg_catalog.jsonb_build_object('slug', p_slug, 'nameFr', p_name_fr, 'descriptionFr', p_description_fr, 'nameAr', p_name_ar,
      'descriptionAr', p_description_ar, 'collection', p_collection, 'scene', p_scene, 'priceMinor', p_price, 'pricingMethod', p_method,
      'customPriceMinor', p_custom, 'customPriceReason', p_reason, 'currency', p_currency, 'expectedUpdatedAt', p_expected_updated_at,
      'expectedCalculatedActivation', p_expected_activation,
      'images', CASE WHEN p_media IS NULL THEN NULL ELSE (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(t.m, t.f, t.a) ORDER BY t.n), '[]'::pg_catalog.jsonb)
        FROM ROWS FROM (pg_catalog.unnest(p_media), pg_catalog.unnest(p_alt_fr), pg_catalog.unnest(p_alt_ar)) WITH ORDINALITY AS t(m, f, a, n)) END);
    v_fp := public.djs_editor_fingerprint('draft-save', p_product, p_expected_revision, v_request);
    -- T3/T5 first: authority, 207209, receipt, existence, revision.
    SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'draft-save', p_product, p_expected_revision, v_fp);
    IF v_begin.replay THEN
      IF v_begin.revision IS NULL OR v_begin.result_updated_at IS NULL OR v_begin.product_deleted THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      o_kind := 'replayed'; o_revision := v_begin.revision; o_updated_at := v_begin.result_updated_at;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- checkRows' first rule; the reference refuses it with the input.
  IF p_media IS NOT NULL AND pg_catalog.cardinality(p_media) > 10 THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-photo-limit');
  END IF;

  -- The route's checks, under 207209. The latest draft is the route's `existing` (findByID draft: true).
  WITH main AS (SELECT m.id, m.updated_at FROM public.jewelry_products m WHERE m.id = p_product),
  chosen AS (SELECT c.id FROM public._jewelry_products_v c JOIN main ON c.parent_id = main.id
    WHERE c.version__status = 'draft' AND (c.updated_at > main.updated_at OR c.latest = true)
    ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC LIMIT 1)
  SELECT d.pricing_method, d.activation, d.updated_at INTO v_latest FROM (
    SELECT v.version_pricing_method::pg_catalog.text AS pricing_method, v.version_calculated_activation_id AS activation, v.version_updated_at AS updated_at
    FROM chosen JOIN public._jewelry_products_v v ON v.id = chosen.id
    UNION ALL
    SELECT p.pricing_method::pg_catalog.text, p.calculated_activation_id, p.updated_at FROM public.jewelry_products p
    WHERE p.id = p_product AND NOT EXISTS (SELECT 1 FROM chosen)) d;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ005', 'mutation-product-not-found');
  END IF;
  IF p_method = 'calculated' AND v_latest.pricing_method IS DISTINCT FROM 'calculated' THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-calculated-fields-refused');
  END IF;
  -- P5-E7: the form showed the latest activation ('' for none); absent when the form did not send the field.
  IF (v_latest.activation IS NOT NULL OR p_expected_activation IS NOT NULL)
     AND p_expected_activation IS DISTINCT FROM (CASE WHEN v_latest.activation IS NULL THEN '' ELSE v_latest.activation::pg_catalog.text END) THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-changed');
  END IF;
  IF (p_collection IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jewelry_collections c WHERE c.id = p_collection))
     OR (p_scene IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jewelry_scenes s WHERE s.id = p_scene)) THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-parent-unavailable');
  END IF;
  -- updateBilingualDraft: the optional expectedUpdatedAt check, at millisecond precision.
  IF p_expected_updated_at IS NOT NULL AND v_latest.updated_at IS DISTINCT FROM p_expected_updated_at::pg_catalog.timestamptz THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-changed');
  END IF;
  SELECT sc.currency::pg_catalog.text INTO v_store FROM public.store_currency sc WHERE sc.id = 1;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  -- checkDocumentLockStatus, then a clock that starts after every stamp the product holds.
  IF NOT p_files_only THEN
    PERFORM public.djs_editor_dm_unlock_product(p_product);
  END IF;
  SELECT * INTO v_newest FROM public.djs_editor_dm_newest(p_product);
  IF v_newest.finite IS NOT TRUE THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  v_clock := GREATEST(v_clock, v_newest.newest);

  -- payload.update({ locale: 'fr', draft: true, data: <every form field> }): the hook's rules up to the
  -- calculated-field rule run before applyPhotoRules, the price rules after it.
  SELECT * INTO v_base FROM public.djs_editor_dm_base(p_product);
  IF NOT v_base.found_base OR v_base.finite IS NOT TRUE THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  v_refusal := public.djs_editor_dm_rule(p_slug, p_currency, p_method, p_custom, p_reason, p_price, v_base.price, v_base.custom, v_base.currency, v_base.method, v_store);
  IF v_refusal IN ('product-slug-format', 'product-store-currency-unavailable', 'product-currency-mismatch', 'product-stored-currency-mismatch', 'product-calculated-fields-refused') THEN
    PERFORM public.djs_editor_refuse('DJ006', v_refusal);
  END IF;
  v_stable := CASE WHEN COALESCE(v_base.stable_id, '') = '' THEN 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::pg_catalog.text ELSE v_base.stable_id END;

  -- applyPhotoRules: a list equal to the saved one (photoRows of both) is stored as sent; any other is a photo change.
  IF p_media IS NOT NULL THEN
    IF v_base.version_id IS NULL THEN
      SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id), pg_catalog.array_agg(NULLIF(public.djs_editor_dm_trim(i.alt_fr), '') ORDER BY i._order, i.id),
        pg_catalog.array_agg(NULLIF(public.djs_editor_dm_trim(i.alt_ar), '') ORDER BY i._order, i.id)
      INTO v_saved_media, v_saved_fr, v_saved_ar FROM public.jewelry_products_images i WHERE i._parent_id = p_product AND i.media_id IS NOT NULL;
    ELSE
      SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id), pg_catalog.array_agg(NULLIF(public.djs_editor_dm_trim(i.alt_fr), '') ORDER BY i._order, i.id),
        pg_catalog.array_agg(NULLIF(public.djs_editor_dm_trim(i.alt_ar), '') ORDER BY i._order, i.id)
      INTO v_saved_media, v_saved_fr, v_saved_ar FROM public._jewelry_products_v_version_images i WHERE i._parent_id = v_base.version_id AND i.media_id IS NOT NULL;
    END IF;
    v_saved_media := COALESCE(v_saved_media, '{}'); v_saved_fr := COALESCE(v_saved_fr, '{}'); v_saved_ar := COALESCE(v_saved_ar, '{}');
    v_list_fr := ARRAY(SELECT NULLIF(public.djs_editor_dm_trim(t.x), '') FROM pg_catalog.unnest(p_alt_fr) WITH ORDINALITY AS t(x, n) ORDER BY t.n);
    v_list_ar := ARRAY(SELECT NULLIF(public.djs_editor_dm_trim(t.x), '') FROM pg_catalog.unnest(p_alt_ar) WITH ORDINALITY AS t(x, n) ORDER BY t.n);
    IF p_media = v_saved_media AND v_list_fr IS NOT DISTINCT FROM v_saved_fr AND v_list_ar IS NOT DISTINCT FROM v_saved_ar THEN
      v_photos := 'as-sent';
    ELSE
      v_photos := 'changed';
      -- checkRows, in its order: at most 10 (above), each photo once, descriptions of at most 200 characters after trimming.
      IF (SELECT pg_catalog.count(DISTINCT x) FROM pg_catalog.unnest(p_media) x) <> pg_catalog.cardinality(p_media) THEN
        PERFORM public.djs_editor_refuse('DJ006', 'product-photo-duplicate');
      END IF;
      IF EXISTS (SELECT 1 FROM pg_catalog.unnest(v_list_fr || v_list_ar) x WHERE public.djs_editor_dm_length(x) > 200) THEN
        PERFORM public.djs_editor_refuse('DJ006', 'product-photo-description-too-long');
      END IF;
      -- The photos new to the product (not in the merge base's rows), in list order; then ascending.
      SELECT COALESCE(pg_catalog.array_agg(t.m ORDER BY t.n), '{}'), COALESCE(pg_catalog.array_agg(t.n::pg_catalog.int4 ORDER BY t.n), '{}')
      INTO v_fresh, v_fresh_at FROM pg_catalog.unnest(p_media) WITH ORDINALITY AS t(m, n) WHERE NOT (t.m = ANY (v_saved_media));
      v_ascending := ARRAY(SELECT x FROM pg_catalog.unnest(v_fresh) x ORDER BY x);
      -- The media update's checkDocumentLockStatus, before the row locks (the order a Payload media update takes).
      IF NOT p_files_only THEN
        FOREACH v_id IN ARRAY v_ascending LOOP
          PERFORM public.djs_editor_dm_unlock_media(v_id);
        END LOOP;
      END IF;
      -- V2-11: the new photos' rows, FOR UPDATE, one statement each in id order, before any check; held to the end.
      FOREACH v_id IN ARRAY v_ascending LOOP
        IF p_files_only THEN
          SELECT md.id, md.filename, md.owner_product_id, md.prefix, md._objectkey INTO v_media FROM public.jewelry_media md WHERE md.id = v_id;
        ELSE
          SELECT md.id, md.filename, md.owner_product_id, md.prefix, md._objectkey INTO v_media FROM public.jewelry_media md WHERE md.id = v_id FOR UPDATE;
        END IF;
        v_found := pg_catalog.array_append(v_found, FOUND);
        v_file := pg_catalog.array_append(v_file, v_media.filename::pg_catalog.text);
        v_holder := pg_catalog.array_append(v_holder, v_media.owner_product_id);
        v_storage := pg_catalog.array_append(v_storage, COALESCE(v_media.prefix, '') <> '' OR COALESCE(v_media._objectkey, '') <> '');
      END LOOP;
      -- Each new photo, in list order: row and file name, the deletion journal, the stored file, then ownership.
      FOR v_k IN 1 .. pg_catalog.cardinality(v_fresh) LOOP
        v_id := v_fresh[v_k];
        v_i := pg_catalog.array_position(v_ascending, v_id);
        IF NOT v_found[v_i] OR COALESCE(v_file[v_i], '') = ''
           OR EXISTS (SELECT 1 FROM public.payload_kv kv WHERE kv.key = 'jewelry-media-delete:' || v_id::pg_catalog.text) THEN
          IF p_files_only THEN
            RETURN;
          END IF;
          PERFORM public.djs_editor_refuse('DJ006', 'product-photo-unavailable');
        END IF;
        v_free := CASE WHEN v_holder[v_i] IS NOT NULL THEN v_holder[v_i] = p_product ELSE NOT public.djs_editor_dm_referenced(v_id, p_product) END;
        IF p_files_only THEN
          o_kind := 'file'; o_position := v_fresh_at[v_k]; o_media := v_id; o_filename := v_file[v_i]; o_last := NOT v_free;
          RETURN NEXT;
          IF NOT v_free THEN
            RETURN;
          END IF;
          CONTINUE;
        END IF;
        -- The writer's confirmation must name this very file: its digest equals the sha256 of the file name read under the
        -- row lock. That binds the confirmation to the name; it cannot prove that a check took place (the writer checks).
        IF NOT EXISTS (SELECT 1 FROM ROWS FROM (pg_catalog.unnest(p_checked_media), pg_catalog.unnest(p_checked_files)) AS c(m, f)
            WHERE c.m = v_id AND c.f = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_file[v_i], 'UTF8')), 'hex')) THEN
          PERFORM public.djs_editor_refuse('DJ006', 'product-photo-storage-unavailable');
        END IF;
        IF NOT v_free THEN
          PERFORM public.djs_editor_refuse('DJ006', 'product-photo-owned');
        END IF;
      END LOOP;
    END IF;
  END IF;
  IF p_files_only THEN
    RETURN;
  END IF;
  IF v_refusal IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', v_refusal);
  END IF;

  -- The French version: every form field, the store currency, the photo list as decided above. It also carries the
  -- request's Arabic texts (R-5): Payload's French update kept the base's Arabic here, a pair no request submitted,
  -- which the history listed and a restore could publish.
  v_clock := public.djs_editor_dm_tick(v_clock);
  v_fr := public.djs_editor_dm_version(p_product, v_base.version_id, v_stable, p_collection, v_store, v_clock, true, p_slug, p_scene, p_price, p_method,
    p_custom, p_reason, v_photos, p_media, CASE WHEN v_photos = 'changed' THEN v_list_fr ELSE p_alt_fr END, CASE WHEN v_photos = 'changed' THEN v_list_ar ELSE p_alt_ar END,
    true, p_name_fr, p_description_fr, p_name_ar, p_description_ar);
  -- afterChange: claimPhotos (each new photo, list order), then the scene synchronizations.
  IF v_photos = 'changed' THEN
    FOR v_k IN 1 .. pg_catalog.cardinality(v_fresh) LOOP
      v_i := pg_catalog.array_position(v_ascending, v_fresh[v_k]);
      IF v_storage[v_i] THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      v_clock := public.djs_editor_dm_tick(v_clock);
      UPDATE public.jewelry_media md SET owner_product_id = p_product, updated_at = v_clock WHERE md.id = v_fresh[v_k];
      IF NOT FOUND THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
    END LOOP;
  END IF;
  IF p_scene IS NOT NULL THEN
    v_clock := public.djs_editor_dm_tick(v_clock);
    PERFORM public.djs_editor_dm_scene(p_scene, v_clock);
  END IF;
  IF v_base.scene IS DISTINCT FROM p_scene AND v_base.scene IS NOT NULL THEN
    v_clock := public.djs_editor_dm_tick(v_clock);
    PERFORM public.djs_editor_dm_scene(v_base.scene, v_clock);
  END IF;

  -- payload.update({ locale: 'ar', draft: true, data: { name, description } }): merged from the French version.
  SELECT * INTO v_ar FROM public.djs_editor_dm_base(p_product);
  IF NOT v_ar.found_base OR v_ar.version_id IS DISTINCT FROM v_fr OR v_ar.finite IS NOT TRUE THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  v_refusal := public.djs_editor_dm_rule(v_ar.slug, v_ar.currency, v_ar.method, v_ar.custom, v_ar.reason, v_ar.price, v_ar.price, v_ar.custom, v_ar.currency, v_ar.method, v_store);
  IF v_refusal IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', v_refusal);
  END IF;
  v_clock := public.djs_editor_dm_tick(v_clock);
  v_stamp := v_clock;
  v_ar_version := public.djs_editor_dm_version(p_product, v_fr, v_stable, p_collection, v_store, v_stamp, true, p_slug, p_scene, p_price, p_method,
    p_custom, p_reason, 'base', NULL, NULL, NULL, true, p_name_fr, p_description_fr, p_name_ar, p_description_ar);
  IF p_scene IS NOT NULL THEN
    v_clock := public.djs_editor_dm_tick(v_clock);
    PERFORM public.djs_editor_dm_scene(p_scene, v_clock);
  END IF;

  -- T3/T5 after the last write: the Arabic version's timestamp is the outcome.
  SELECT * INTO v_complete FROM public.djs_editor_complete(p_owner, p_operation, 'draft-save', p_product, v_fp, v_begin.revision, v_stamp, false);
  IF v_complete.result_updated_at IS DISTINCT FROM v_stamp OR v_complete.revision IS NULL OR v_ar_version IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  o_kind := 'saved'; o_revision := v_complete.revision; o_updated_at := v_complete.result_updated_at;
  RETURN NEXT;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Callable functions.

-- The read-only pass before the save: authority, 207209, then the save's own checks without any lock or write. Answers
-- the photos whose stored file the writer must check, in list order (stop_after: the save refuses after this file).
-- Every refusal of the save before its file checks answers no rows: the save, in the same transaction, refuses it.
CREATE FUNCTION public.djs_product_draft_photo_files(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_slug pg_catalog.text, p_name_fr pg_catalog.text, p_description_fr pg_catalog.text, p_name_ar pg_catalog.text,
  p_description_ar pg_catalog.text, p_collection pg_catalog.int4, p_scene pg_catalog.int4, p_price pg_catalog.numeric, p_method pg_catalog.text,
  p_custom pg_catalog.numeric, p_reason pg_catalog.text, p_currency pg_catalog.text, p_expected_updated_at pg_catalog.text, p_expected_activation pg_catalog.text,
  p_media pg_catalog.int4[], p_alt_fr pg_catalog.text[], p_alt_ar pg_catalog.text[])
RETURNS TABLE(media_id pg_catalog.int4, media_filename pg_catalog.text, stop_after pg_catalog.bool)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_media pg_catalog.int4[]; v_files pg_catalog.text[]; v_last pg_catalog.bool[];
BEGIN
  IF NOT public.djs_editor_dm_v4(p_operation) OR p_product IS NULL OR p_product <= 0 THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- Outside the block below: a caught refusal must not release them.
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  -- V2-05 P1: a read under the grant of exactly this operation, product and revision (000 djs_grant_reads), never
  -- under one this transaction consumed for another product or operation.
  IF NOT public.djs_grant_reads(p_owner, p_session, p_operation, p_product, p_expected_revision, ARRAY['draft-save']) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  BEGIN
    SELECT pg_catalog.array_agg(s.o_media ORDER BY s.o_position), pg_catalog.array_agg(s.o_filename ORDER BY s.o_position), pg_catalog.array_agg(s.o_last ORDER BY s.o_position)
    INTO v_media, v_files, v_last
    FROM public.djs_editor_dm_save(true, p_owner, p_session, p_operation, p_product, p_expected_revision, p_slug, p_name_fr, p_description_fr, p_name_ar,
      p_description_ar, p_collection, p_scene, p_price, p_method, p_custom, p_reason, p_currency, p_expected_updated_at, p_expected_activation,
      p_media, p_alt_fr, p_alt_ar, NULL, NULL) s
    WHERE s.o_kind = 'file';
  EXCEPTION WHEN SQLSTATE 'DJ001' OR SQLSTATE 'DJ003' OR SQLSTATE 'DJ004' OR SQLSTATE 'DJ005' OR SQLSTATE 'DJ006' OR SQLSTATE 'DJ007' THEN
    RETURN;
  END;
  RETURN QUERY SELECT t.m, t.f, t.l FROM ROWS FROM (pg_catalog.unnest(v_media), pg_catalog.unnest(v_files), pg_catalog.unnest(v_last)) WITH ORDINALITY AS t(m, f, l, n) ORDER BY t.n;
END
$fn$;

-- The draft save. p_checked_media / p_checked_files: the photos whose file the writer found in this transaction, with
-- the sha256 (hex) of each file name djs_product_draft_photo_files answered.
CREATE FUNCTION public.djs_product_save_draft(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_slug pg_catalog.text, p_name_fr pg_catalog.text, p_description_fr pg_catalog.text, p_name_ar pg_catalog.text,
  p_description_ar pg_catalog.text, p_collection pg_catalog.int4, p_scene pg_catalog.int4, p_price pg_catalog.numeric, p_method pg_catalog.text,
  p_custom pg_catalog.numeric, p_reason pg_catalog.text, p_currency pg_catalog.text, p_expected_updated_at pg_catalog.text, p_expected_activation pg_catalog.text,
  p_media pg_catalog.int4[], p_alt_fr pg_catalog.text[], p_alt_ar pg_catalog.text[], p_checked_media pg_catalog.int4[], p_checked_files pg_catalog.text[])
RETURNS TABLE(replayed pg_catalog.bool, saved_revision pg_catalog.text, saved_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF NOT public.djs_editor_dm_v4(p_operation) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  RETURN QUERY SELECT s.o_kind = 'replayed', s.o_revision, s.o_updated_at
  FROM public.djs_editor_dm_save(false, p_owner, p_session, p_operation, p_product, p_expected_revision, p_slug, p_name_fr, p_description_fr, p_name_ar,
    p_description_ar, p_collection, p_scene, p_price, p_method, p_custom, p_reason, p_currency, p_expected_updated_at, p_expected_activation,
    p_media, p_alt_fr, p_alt_ar, p_checked_media, p_checked_files) s;
END
$fn$;

-- The atomic collection move (moveProductsToCollection), for 1–100 products, each with its expected revision.
-- p_operation is the envelope id (UUID v4); the products' operation ids are djs_editor_dm_members(p_operation, ascending).
-- Rows in the request's order: moved (a version was written), replayed (the whole batch replayed), the product's
-- revision and the written version's timestamp (NULL when nothing was written for it).
CREATE FUNCTION public.djs_product_move_to_collection(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid,
  p_collection pg_catalog.int4, p_products pg_catalog.int4[], p_expected_revisions pg_catalog.text[])
RETURNS TABLE(moved_product pg_catalog.int4, moved pg_catalog.bool, replayed pg_catalog.bool, moved_revision pg_catalog.text, moved_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_sorted pg_catalog.int4[]; v_sorted_rev pg_catalog.text[]; v_request pg_catalog.jsonb; v_n pg_catalog.int4; v_k pg_catalog.int4; v_id pg_catalog.int4;
  v_members pg_catalog.uuid[]; v_fps pg_catalog.text[] := '{}'; v_before pg_catalog.text[] := '{}'; v_replays pg_catalog.int4 := 0;
  v_replay_at pg_catalog.timestamptz[] := '{}'; v_begin record; v_complete record; v_state record; v_base record;
  v_newest record; v_target pg_catalog.text; v_moves pg_catalog.bool[] := '{}'; v_live pg_catalog.bool[] := '{}'; v_store pg_catalog.text;
  v_refusal pg_catalog.text; v_clock pg_catalog.timestamptz := '-infinity'; v_stamp pg_catalog.timestamptz; v_written pg_catalog.timestamptz[] := '{}';
  v_revisions pg_catalog.text[] := '{}';
BEGIN
  IF NOT public.djs_editor_dm_v4(p_operation) OR p_collection IS NULL OR p_collection <= 0 OR p_products IS NULL OR p_expected_revisions IS NULL
     OR pg_catalog.array_ndims(p_products) <> 1 OR pg_catalog.array_ndims(p_expected_revisions) <> 1
     OR pg_catalog.cardinality(p_products) NOT BETWEEN 1 AND 100 OR pg_catalog.cardinality(p_products) <> pg_catalog.cardinality(p_expected_revisions)
     OR pg_catalog.array_position(p_products, NULL) IS NOT NULL OR pg_catalog.array_position(p_expected_revisions, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_products) x WHERE x <= 0)
     OR (SELECT pg_catalog.count(DISTINCT x) FROM pg_catalog.unnest(p_products) x) <> pg_catalog.cardinality(p_products) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  v_n := pg_catalog.cardinality(p_products);
  SELECT pg_catalog.array_agg(t.p ORDER BY t.p), pg_catalog.array_agg(t.r ORDER BY t.p) INTO v_sorted, v_sorted_rev
  FROM ROWS FROM (pg_catalog.unnest(p_products), pg_catalog.unnest(p_expected_revisions)) AS t(p, r);
  -- Every member's fingerprint covers the whole request, so a retry must be the same request.
  v_request := public.djs_editor_dm_move_request(p_collection, v_sorted, v_sorted_rev);
  v_members := public.djs_editor_dm_members(p_operation, v_sorted);
  -- V2-05 P1: the transaction's grant (000-grant-authority.sql), applied once to the envelope: its id, the collection
  -- and the whole request. Each member's begin then accepts it (djs_grant_moved): the members' ids derive from it.
  IF NOT public.djs_grant_applied(p_owner, p_session, 'collection-move', p_operation, p_collection, NULL,
       public.djs_editor_fingerprint('collection-move', p_collection, NULL, v_request)) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  -- T3/T5: one begin per product, its own operation id, ascending product ids, before any statement on product state.
  -- The first member's is the envelope id: a reuse of it for another request is refused here, before anything else.
  -- Each begin re-authorizes: FOR SHARE again on the owner and session rows this transaction holds (never a wait).
  FOR v_k IN 1 .. v_n LOOP
    v_fps := pg_catalog.array_append(v_fps, public.djs_editor_fingerprint('collection-move', v_sorted[v_k], v_sorted_rev[v_k], v_request));
    SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, v_members[v_k], 'collection-move', v_sorted[v_k], v_sorted_rev[v_k], v_fps[v_k]);
    IF v_begin.replay THEN
      IF v_begin.revision IS NULL OR v_begin.product_deleted THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      v_replays := v_replays + 1;
    END IF;
    v_before := pg_catalog.array_append(v_before, v_begin.revision);
    v_replay_at := pg_catalog.array_append(v_replay_at, v_begin.result_updated_at);
  END LOOP;
  IF v_replays = v_n THEN
    RETURN QUERY SELECT t.p, v_replay_at[pg_catalog.array_position(v_sorted, t.p)] IS NOT NULL, true, v_before[pg_catalog.array_position(v_sorted, t.p)],
      v_replay_at[pg_catalog.array_position(v_sorted, t.p)]
    FROM pg_catalog.unnest(p_products) WITH ORDINALITY AS t(p, n) ORDER BY t.n;
    RETURN;
  END IF;
  IF v_replays > 0 THEN
    PERFORM public.djs_editor_refuse('DJ006', 'collection-move-replay-mixed');
  END IF;

  -- The service's checks, under 207209, in the request's order.
  SELECT c._status::pg_catalog.text INTO v_target FROM public.jewelry_collections c WHERE c.id = p_collection;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ006', 'collection-move-target-not-found');
  END IF;
  FOR v_k IN 1 .. v_n LOOP
    v_id := p_products[v_k];
    WITH main AS (SELECT m.id, m.updated_at, m.created_at, m._status, m.collection_id FROM public.jewelry_products m WHERE m.id = v_id),
    chosen AS (SELECT c.id FROM public._jewelry_products_v c JOIN main ON c.parent_id = main.id
      WHERE c.version__status = 'draft' AND (c.updated_at > main.updated_at OR c.latest = true)
      ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC LIMIT 1)
    SELECT main._status::pg_catalog.text AS main_status, v.id IS NOT NULL AS draft_latest,
      CASE WHEN v.id IS NOT NULL THEN v.version_collection_id ELSE main.collection_id END AS latest_collection,
      (pg_catalog.isfinite(main.updated_at) AND pg_catalog.isfinite(main.created_at) AND (v.id IS NULL OR (pg_catalog.isfinite(v.updated_at)
        AND pg_catalog.isfinite(v.created_at) AND COALESCE(pg_catalog.isfinite(v.version_updated_at), true)
        AND COALESCE(pg_catalog.isfinite(v.version_created_at), true)))) AS finite
    INTO v_state FROM main LEFT JOIN chosen ON true LEFT JOIN public._jewelry_products_v v ON v.id = chosen.id;
    IF NOT FOUND THEN
      PERFORM public.djs_editor_refuse('DJ006', 'collection-move-product-not-found');
    END IF;
    IF v_state.finite IS NOT TRUE THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    IF v_state.main_status = 'published' AND v_state.draft_latest THEN
      PERFORM public.djs_editor_refuse('DJ006', 'collection-move-pending-draft');
    END IF;
    IF v_state.main_status = 'published' AND v_target IS DISTINCT FROM 'published' THEN
      PERFORM public.djs_editor_refuse('DJ006', 'collection-move-target-draft');
    END IF;
    v_live := pg_catalog.array_append(v_live, v_state.main_status = 'published');
    v_moves := pg_catalog.array_append(v_moves, v_state.latest_collection IS DISTINCT FROM p_collection);
  END LOOP;

  IF true = ANY (v_moves) THEN
    SELECT sc.currency::pg_catalog.text INTO v_store FROM public.store_currency sc WHERE sc.id = 1;
    IF NOT FOUND THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
  END IF;
  -- Each moved product, ascending: payload.update({ locale: 'fr', draft: true, data: { collection } }) for a draft; for a
  -- published product, payload.update({ locale: 'fr', draft: false, data: { collection, _status: 'published' } }): the
  -- publication write (its edit locks, rules, main row, version and scene), its outcome the main row's updated_at. A
  -- calculated price on sale passes as a content re-publication (P5-6); any other calculated case needs the writer's
  -- evaluator, which a move does not run: refused ('product-calculated-price-refused').
  FOR v_k IN 1 .. v_n LOOP
    v_id := v_sorted[v_k];
    IF NOT v_moves[pg_catalog.array_position(p_products, v_id)] THEN
      v_written := pg_catalog.array_append(v_written, NULL::pg_catalog.timestamptz);
      CONTINUE;
    END IF;
    IF v_live[pg_catalog.array_position(p_products, v_id)] THEN
      v_stamp := public.djs_editor_lifecycle_publication(v_id, 'published', p_collection, NULL);
      v_clock := GREATEST(v_clock, v_stamp);
      v_written := pg_catalog.array_append(v_written, v_stamp);
      CONTINUE;
    END IF;
    PERFORM public.djs_editor_dm_unlock_product(v_id);
    SELECT * INTO v_newest FROM public.djs_editor_dm_newest(v_id);
    IF v_newest.finite IS NOT TRUE THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    v_clock := GREATEST(v_clock, v_newest.newest);
    SELECT * INTO v_base FROM public.djs_editor_dm_base(v_id);
    IF NOT v_base.found_base OR v_base.finite IS NOT TRUE THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    -- The hook's draft rules on the base: the move writes no field they read.
    v_refusal := public.djs_editor_dm_rule(v_base.slug, v_base.currency, v_base.method, v_base.custom, v_base.reason, v_base.price, v_base.price, v_base.custom,
      v_base.currency, v_base.method, v_store);
    IF v_refusal IS NOT NULL THEN
      PERFORM public.djs_editor_refuse('DJ006', v_refusal);
    END IF;
    v_clock := public.djs_editor_dm_tick(v_clock);
    v_stamp := v_clock;
    PERFORM public.djs_editor_dm_version(v_id, v_base.version_id,
      CASE WHEN COALESCE(v_base.stable_id, '') = '' THEN 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::pg_catalog.text ELSE v_base.stable_id END,
      p_collection, v_store, v_stamp, false, NULL, NULL, NULL, NULL, NULL, NULL, 'base', NULL, NULL, NULL, false, NULL, NULL, NULL, NULL);
    -- afterChange: no photo is new; the scene did not change, so it is synchronized once.
    IF v_base.scene IS NOT NULL THEN
      v_clock := public.djs_editor_dm_tick(v_clock);
      PERFORM public.djs_editor_dm_scene(v_base.scene, v_clock);
    END IF;
    v_written := pg_catalog.array_append(v_written, v_stamp);
  END LOOP;
  -- T3/T5: one complete per product, ascending, after the last write; "wrote nothing" for a product already in the target.
  FOR v_k IN 1 .. v_n LOOP
    SELECT * INTO v_complete FROM public.djs_editor_complete(p_owner, v_members[v_k], 'collection-move', v_sorted[v_k], v_fps[v_k], v_before[v_k], v_written[v_k], false);
    IF v_complete.revision IS NULL OR v_complete.result_updated_at IS DISTINCT FROM v_written[v_k] THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    v_revisions := pg_catalog.array_append(v_revisions, v_complete.revision);
  END LOOP;
  RETURN QUERY SELECT t.p, v_written[pg_catalog.array_position(v_sorted, t.p)] IS NOT NULL, false, v_revisions[pg_catalog.array_position(v_sorted, t.p)],
    v_written[pg_catalog.array_position(v_sorted, t.p)]
  FROM pg_catalog.unnest(p_products) WITH ORDINALITY AS t(p, n) ORDER BY t.n;
END
$fn$;

-- Owner-only receipt lookup of a collection move, for a client whose answer was lost, given its whole original request
-- (envelope id, target, every product with its expected revision). Authority first, then a shared 207209 (a writer still
-- holding it past the cap: DJ008), then, for each member's operation id, its receipt. The answer is what a retry of that
-- exact request would find, without writing:
-- - every member's receipt matches (kind, product and the fingerprint of this request): receipt_found true for all;
-- - no member has a receipt: receipt_found false for all, "not committed as of now", final only once the original request
--   ended (the writer answers 'operation-outcome-pending' while it is in flight);
-- - any member's id holds another request's receipt (another set, a subset or superset, other revisions, another target,
--   another kind): DJ003 'mutation-key-reused', as the retry would be refused;
-- - some members found and others absent (impossible for a move, which commits all or none): DJ007.
CREATE FUNCTION public.djs_product_move_receipts(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid,
  p_collection pg_catalog.int4, p_products pg_catalog.int4[], p_expected_revisions pg_catalog.text[])
RETURNS TABLE(receipt_product pg_catalog.int4, receipt_found pg_catalog.bool, receipt_revision pg_catalog.text, receipt_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_sorted pg_catalog.int4[]; v_sorted_rev pg_catalog.text[]; v_request pg_catalog.jsonb; v_members pg_catalog.uuid[]; v_n pg_catalog.int4; v_k pg_catalog.int4;
  v_stored record; v_matched pg_catalog.int4 := 0; v_absent pg_catalog.int4 := 0; v_revisions pg_catalog.text[] := '{}'; v_at pg_catalog.timestamptz[] := '{}';
BEGIN
  IF NOT public.djs_editor_dm_v4(p_operation) OR p_collection IS NULL OR p_collection <= 0 OR p_products IS NULL OR p_expected_revisions IS NULL
     OR pg_catalog.array_ndims(p_products) <> 1 OR pg_catalog.array_ndims(p_expected_revisions) <> 1
     OR pg_catalog.cardinality(p_products) NOT BETWEEN 1 AND 100 OR pg_catalog.cardinality(p_products) <> pg_catalog.cardinality(p_expected_revisions)
     OR pg_catalog.array_position(p_products, NULL) IS NOT NULL OR pg_catalog.array_position(p_expected_revisions, NULL) IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_products) x WHERE x <= 0)
     OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_expected_revisions) r WHERE r !~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$')
     OR (SELECT pg_catalog.count(DISTINCT x) FROM pg_catalog.unnest(p_products) x) <> pg_catalog.cardinality(p_products) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  v_n := pg_catalog.cardinality(p_products);
  SELECT pg_catalog.array_agg(t.p ORDER BY t.p), pg_catalog.array_agg(t.r ORDER BY t.p) INTO v_sorted, v_sorted_rev
  FROM ROWS FROM (pg_catalog.unnest(p_products), pg_catalog.unnest(p_expected_revisions)) AS t(p, r);
  v_request := public.djs_editor_dm_move_request(p_collection, v_sorted, v_sorted_rev);
  -- V2-05 A5: under a lookup grant ('product.moveReceipt') for this envelope, collection and request, applied once.
  IF NOT public.djs_grant_applied(p_owner, p_session, 'move-receipt', p_operation, p_collection, NULL,
       public.djs_editor_fingerprint('move-receipt', p_collection, NULL, v_request)) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(207209);
  EXCEPTION WHEN lock_not_available THEN
    PERFORM public.djs_editor_refuse('DJ008', 'operation-outcome-pending');
  END;
  v_members := public.djs_editor_dm_members(p_operation, v_sorted);
  FOR v_k IN 1 .. v_n LOOP
    SELECT r.operation_kind, r.product_id, r.request_fingerprint, r.result_revision, r.result_updated_at INTO v_stored
    FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = v_members[v_k];
    IF NOT FOUND THEN
      v_absent := v_absent + 1;
    ELSIF v_stored.operation_kind = 'collection-move' AND v_stored.product_id = v_sorted[v_k]
        AND v_stored.request_fingerprint = public.djs_editor_fingerprint('collection-move', v_sorted[v_k], v_sorted_rev[v_k], v_request) THEN
      v_matched := v_matched + 1;
    ELSE
      PERFORM public.djs_editor_refuse('DJ003', 'mutation-key-reused');
    END IF;
    v_revisions := pg_catalog.array_append(v_revisions, v_stored.result_revision);
    v_at := pg_catalog.array_append(v_at, v_stored.result_updated_at);
  END LOOP;
  IF v_matched > 0 AND v_absent > 0 THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  RETURN QUERY SELECT t.p, v_matched = v_n, v_revisions[pg_catalog.array_position(v_sorted, t.p)], v_at[pg_catalog.array_position(v_sorted, t.p)]
  FROM pg_catalog.unnest(p_products) WITH ORDINALITY AS t(p, n) ORDER BY t.n;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Ownership and EXECUTE.

REVOKE ALL ON FUNCTION public.djs_editor_dm_trim(text), public.djs_editor_dm_length(text), public.djs_editor_dm_positive(numeric),
  public.djs_editor_dm_rule(text, text, text, numeric, text, numeric, numeric, numeric, text, text, text), public.djs_editor_dm_tick(timestamptz),
  public.djs_editor_dm_object_id(), public.djs_editor_dm_v4(uuid), public.djs_editor_dm_member(uuid, integer), public.djs_editor_dm_members(uuid, integer[]),
  public.djs_editor_dm_move_request(integer, integer[], text[]), public.djs_editor_dm_base(integer), public.djs_editor_dm_newest(integer),
  public.djs_editor_dm_unlock_product(integer), public.djs_editor_dm_unlock_media(integer), public.djs_editor_dm_referenced(integer, integer),
  public.djs_editor_dm_scene(integer, timestamptz),
  public.djs_editor_dm_version(integer, integer, text, integer, text, timestamptz, boolean, text, integer, numeric, text, numeric, text, text, integer[], text[], text[], boolean, text, text, text, text),
  public.djs_editor_dm_save(boolean, integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[], integer[], text[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_editor_dm_trim(text), public.djs_editor_dm_length(text), public.djs_editor_dm_positive(numeric),
  public.djs_editor_dm_rule(text, text, text, numeric, text, numeric, numeric, numeric, text, text, text), public.djs_editor_dm_tick(timestamptz),
  public.djs_editor_dm_object_id(), public.djs_editor_dm_v4(uuid), public.djs_editor_dm_member(uuid, integer), public.djs_editor_dm_members(uuid, integer[]),
  public.djs_editor_dm_move_request(integer, integer[], text[]), public.djs_editor_dm_base(integer), public.djs_editor_dm_newest(integer),
  public.djs_editor_dm_unlock_product(integer), public.djs_editor_dm_unlock_media(integer), public.djs_editor_dm_referenced(integer, integer),
  public.djs_editor_dm_scene(integer, timestamptz),
  public.djs_editor_dm_version(integer, integer, text, integer, text, timestamptz, boolean, text, integer, numeric, text, numeric, text, text, integer[], text[], text[], boolean, text, text, text, text),
  public.djs_editor_dm_save(boolean, integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[], integer[], text[])
  TO djs_product_editor;

REVOKE ALL ON FUNCTION
  public.djs_product_draft_photo_files(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[]),
  public.djs_product_save_draft(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[], integer[], text[]),
  public.djs_product_move_to_collection(integer, text, uuid, integer, integer[], text[]),
  public.djs_product_move_receipts(integer, text, uuid, integer, integer[], text[])
  FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_draft_photo_files(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[]) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_save_draft(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[], integer[], text[]) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_move_to_collection(integer, text, uuid, integer, integer[], text[]) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_move_receipts(integer, text, uuid, integer, integer[], text[]) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT EXECUTE ON FUNCTION
  public.djs_product_draft_photo_files(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[]),
  public.djs_product_save_draft(integer, text, uuid, integer, text, text, text, text, text, text, integer, integer, numeric, text, numeric, text, text, text, text, integer[], text[], text[], integer[], text[]),
  public.djs_product_move_to_collection(integer, text, uuid, integer, integer[], text[]),
  public.djs_product_move_receipts(integer, text, uuid, integer, integer[], text[])
  TO djs_v3_manager;

INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (6, '06-020-draft-move.sql');
COMMIT;
