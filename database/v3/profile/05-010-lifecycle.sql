-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- Native product lifecycle through writer definer functions:
-- publish, hide, delete (never-published drafts only) and version restore.
-- Native product writes get their database rights from SECURITY DEFINER
-- functions executed by the trusted writer, not from grants to the Manager
-- runtime.
--
-- V2 applied this file as its superuser administrator, after
-- 001-product-editor.sql, on a marked disposable test database or on a database
-- the operator confirmed by name; here the install guard below confirms the
-- target. Never on a shared or developer database.
--
-- Ported from a TypeScript reference implementation of publish, hide, delete
-- and restore (with their shared rules), which mirrors Payload 3.90.2. The
-- same rows are written, the same eligibility checks run, now under 207209
-- (taken by djs_editor_begin), and each refusal is DJ006 with the reference's
-- reason code. The differences of this port are listed below.
--
-- Callable functions (owner djs_product_editor, SECURITY DEFINER, EXECUTE to
-- djs_v205_writer only). Each one: fingerprint from its canonical arguments →
-- djs_editor_begin (lock cap, owner and session FOR SHARE, 207209, receipt,
-- existence, revision) → a replay returns the stored outcome and writes
-- nothing → the route's checks and the hook's rules → the writes →
-- djs_editor_complete after the last write → the receipt.
--   djs_product_publish(owner, session, operation, product, expected revision)
--   djs_product_hide(owner, session, operation, product, expected revision)
--   djs_product_delete_draft(owner, session, operation, product, expected revision)   complete(p_deleted = true)
--   djs_product_restore_version(owner, session, operation, product, expected revision, version, expected latest version)
-- Helpers are administrator-owned SECURITY INVOKER `djs_editor_lifecycle_*`
-- functions, executable by djs_product_editor only; they run with the editor's
-- rights inside the calling definer function.
--
-- These definers also handle, natively:
-- - a calculated-price publication, ported from calculated-price-
--   activations.ts checkCalculatedPublication: the content re-publication of
--   the price already on sale passes; otherwise the activation, its approval and
--   every binding the approval names are checked and locked FOR SHARE in every
--   calculated-price writer's order (product, store currency, quote, draft,
--   reviews, approval), as Payload's hook does. The one check the database
--   cannot run, the screen's own evaluator (the retired calculated-pricing
--   engine (v1) and the digest reproduced, calculated-price-readiness.ts), runs
--   in the writer on the rows djs_product_calculated_state answers under those
--   locks; the writer passes the activation it found "Approuvé" as p_confirmed
--   (the draft save's file-check pattern, 020: the confirmation is bound to that
--   activation, the writer is the one checking). The calculated-price trigger
--   djs_calc_price_publish checks again. Every refusal is
--   'product-calculated-price-refused' (CALCULATED_PUBLICATION_REFUSAL), as
--   Payload's;
-- - a restore whose photo rows or primary photo differ from the merge base's,
--   ported from product-photos.ts applyPhotoRules and claimPhotos: the photo
--   rules in the hook's order, the new photos' stored files checked by the
--   writer under 207209 (djs_product_restore_photo_files, then the restore with
--   the sha256 of each file name, re-read under the photo row lock), the claims;
-- - the publication write of a published product's collection move
--   (djs_editor_lifecycle_publication with p_collection, called by
--   020-draft-move.sql).
-- Still refused, nothing written, as in the reference:
-- - delete of anything but a never-published draft ('product-ever-published'),
--   or of a product with calculated-price drafts ('product-calculated-drafts').
--   Decided after 207209: a publication that committed first is seen. (The
--   reference found Payload's delete service reading eligibility before its
--   207209 and deleting a product a concurrent publication had just put on
--   sale.)
--
-- Differences from the TypeScript reference (none changes a stored value the
-- Manager writes):
-- - timestamps come from the database clock (clock_timestamp() truncated to
--   milliseconds), not the writer's; they still strictly increase within the
--   operation and start after the newest updated_at the product holds;
-- - a scene's new updated_at is also kept after its current one (the scene's
--   rows are read under its row lock), so a host clock behind Payload's never
--   moves a scene back;
-- - a product the begin found but whose main row is gone afterwards cannot
--   occur under 207209; it is refused as unreadable (DJ007);
-- - numbers are checked as stored (numeric), where Payload reads a double: a
--   fractional amount that a double rounds to a safe integer is refused here
--   (direct SQL only: the Manager writes whole amounts);
-- - the scene order compares scene_order as numeric, where Payload subtracts
--   doubles: values a double cannot tell apart, and NaN (which Payload's
--   comparator treats as "equal, compare the slugs"; numeric sorts it last),
--   can order differently. Direct SQL only: the Manager writes numbers;
-- - JavaScript string semantics are reproduced for the rules that use them:
--   `.trim()` (djs_editor_lifecycle_trim) and `.length` in UTF-16 units
--   (djs_editor_lifecycle_length). The scene order compares slugs with
--   COLLATE "C", which equals `localeCompare` for slugs of the slug pattern
--   (lowercase Latin letters, digits, hyphens); a slug outside it (direct SQL
--   only) may sort differently.
-- Answers that differ from the reference's (the writer maps SQLSTATEs):
-- - a missing product is the contract's DJ005 'mutation-product-not-found'
--   (404) for all four operations, checked by djs_editor_begin before any
--   route check; a missing or foreign version of a restore is DJ005
--   'product-version-missing' (404, as the reference's not-found and Payload);
-- - a lock wait past the 5 s cap is 55P03: the writer answers 503 'busy', where
--   the reference answered the conflict 'product-busy' (409);
-- - every rule refusal is DJ006 (409 with its reason), including the reasons
--   the reference classed 'invalid' (the hook's rules, readiness, validation,
--   the restore rules) and 'conflict'.
-- Mirrored on purpose (Payload 3.90.2, not repaired): publish and hide
-- synchronize only the merge base's scene (the previous document is the merge
-- base), so a pending draft that moved the product to another scene leaves the
-- old scene's order naming it until that scene's next synchronization.
--
-- Triggers on the written tables, checked for what the editor needs:
-- - djs_currency_lock (statement, invoker): settings and 207209 only;
--   READ COMMITTED is guaranteed by djs_editor_prepare;
-- - djs_currency_price_guard (row, invoker): reads
--   store_currency (id, currency);
-- - djs_calc_price_guard (row, invoker): returns at once unless the row
--   is calculated; a calculated row (USD store only) reads
--   calculated_price_activations (id, product_id, approval_id, amount_minor).
--   Its publication branch (FOR SHARE on the store currency, quotes, drafts,
--   reviews and approvals) runs with the editor's rights when a publication
--   puts a calculated price on sale: the grants below;
-- - the revision triggers (security definer, owned by the migrator) and
--   djs_product_revision_lock (invoker, settings and 207209 only): nothing;
-- - foreign-key actions run as the table owner (cascades, SET NULL on media
--   owners and calculated-price records, whose guards refuse it:
--   'product-calculated-drafts').
--
-- Grants to djs_product_editor added by this file (001 already grants the
-- guard's: users and sessions lock columns, revisions, epoch, receipts,
-- jewelry_products (id)). Column-level wherever PostgreSQL has it; DELETE is
-- table-level only. No INSERT on jewelry_products and no use of its sequence.
--
-- | Table                               | SELECT                                     | INSERT                                  | UPDATE                    | DELETE | Used by                          |
-- |-------------------------------------|--------------------------------------------|-----------------------------------------|---------------------------|--------|----------------------------------|
-- | jewelry_products                    | product columns (below)                    | —                                       | product columns but id    | yes    | publish, hide (main row), delete |
-- | jewelry_products_locales            | id, _parent_id, _locale, name, description | _parent_id, _locale, name, description  | —                         | yes    | publish, hide                    |
-- | jewelry_products_images             | id, _parent_id, _order, media_id, alt_fr, alt_ar | the same                          | _order                    | yes    | publish, hide                    |
-- | _jewelry_products_v                 | version columns (below)                    | version columns but id                  | latest                    | yes    | all; delete removes them         |
-- | _jewelry_products_v_locales         | id, _parent_id, _locale, version_name, version_description | _parent_id, _locale, version_name, version_description | — | —   | all but delete                   |
-- | _jewelry_products_v_version_images  | id, _parent_id, _order, media_id, alt_fr, alt_ar, _uuid | _parent_id, _order, media_id, alt_fr, alt_ar, _uuid | — | — | all but delete               |
-- | jewelry_scenes                      | id, updated_at                             | —                                       | updated_at                | —      | scene synchronization            |
-- | jewelry_scenes_rels                 | parent_id, path                            | parent_id, path, "order", jewelry_products_id | —                   | yes    | scene synchronization            |
-- | payload_locked_documents            | id                                         | —                                       | —                         | yes    | edit locks (publish, hide, delete, scenes) |
-- | payload_locked_documents_rels       | parent_id, path, jewelry_products_id, jewelry_scenes_id | —                          | —                         | —      | edit locks                       |
-- | store_currency                      | id, currency                               | —                                       | updated_at (row lock)     | —      | rules; currency guard; publication lock |
-- | jewelry_collections                 | id                                         | —                                       | —                         | —      | readiness                        |
-- | jewelry_media                       | id, filename, width, height, owner_product_id, prefix, _objectkey, alt_fr, alt_ar | — | owner_product_id, updated_at | — | readiness; restore photos and claims |
-- | payload_kv                          | key                                        | —                                       | —                         | —      | deletion journal (restore)       |
-- | calculated_price_drafts             | the evaluator's columns (below)            | —                                       | updated_at (row lock)     | —      | delete eligibility; publication  |
-- | calculated_price_activations        | id, product_id, approval_id, amount_minor  | —                                       | —                         | —      | price guard on calculated rows   |
-- | gold_quotes, calculated_price_overlap_reviews, calculated_price_approvals | the evaluator's columns | — | updated_at (row lock) | — | calculated-price publication |
-- | calculated_price_basis_acknowledgements | the evaluator's columns                | —                                       | —                         | —      | calculated-price publication     |
-- | users                               | email (001 grants id, role, active)        | —                                       | —                         | —      | the evaluator's author labels    |
-- Row locks (FOR SHARE) need UPDATE on one column. On the four calculated-price tables it is updated_at, which their own
-- guards refuse to change except while superseding (superseded_at, not granted): every UPDATE the editor could send is
-- refused. On store_currency, updated_at is touched by no function here.
-- Sequences (USAGE, for the serial ids of rows inserted): _jewelry_products_v_id_seq, _jewelry_products_v_locales_id_seq,
-- _jewelry_products_v_version_images_id_seq, jewelry_products_locales_id_seq, jewelry_scenes_rels_id_seq.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 5 of the profile).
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
    RAISE EXCEPTION 'V3 install: 05-010-lifecycle.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql' THEN
    RAISE EXCEPTION 'V3 install: 05-010-lifecycle.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------------
-- Grants (see the table above).

GRANT SELECT (stable_id, slug, collection_id, scene_id, scene_order, primary_media_id, price_minor, currency, updated_at, created_at, _status,
  pricing_method, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id),
  UPDATE (stable_id, slug, collection_id, scene_id, scene_order, primary_media_id, price_minor, currency, updated_at, created_at, _status,
  pricing_method, custom_price_minor, custom_price_reason, calculated_price_minor, calculated_activation_id),
  DELETE ON public.jewelry_products TO djs_product_editor;
GRANT SELECT (id, _parent_id, _locale, name, description), INSERT (_parent_id, _locale, name, description), DELETE ON public.jewelry_products_locales TO djs_product_editor;
GRANT SELECT (id, _parent_id, _order, media_id, alt_fr, alt_ar), INSERT (id, _parent_id, _order, media_id, alt_fr, alt_ar), UPDATE (_order), DELETE
  ON public.jewelry_products_images TO djs_product_editor;
GRANT SELECT (id, parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order, version_primary_media_id,
  version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, latest, version_pricing_method,
  version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor, version_calculated_activation_id),
  INSERT (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order, version_primary_media_id,
  version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, snapshot, published_locale, latest,
  version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor, version_calculated_activation_id),
  UPDATE (latest), DELETE ON public._jewelry_products_v TO djs_product_editor;
GRANT SELECT (id, _parent_id, _locale, version_name, version_description), INSERT (_parent_id, _locale, version_name, version_description)
  ON public._jewelry_products_v_locales TO djs_product_editor;
GRANT SELECT (id, _parent_id, _order, media_id, alt_fr, alt_ar, _uuid), INSERT (_parent_id, _order, media_id, alt_fr, alt_ar, _uuid)
  ON public._jewelry_products_v_version_images TO djs_product_editor;
GRANT SELECT (id, updated_at), UPDATE (updated_at) ON public.jewelry_scenes TO djs_product_editor;
GRANT SELECT (parent_id, path), INSERT (parent_id, path, "order", jewelry_products_id), DELETE ON public.jewelry_scenes_rels TO djs_product_editor;
GRANT SELECT (id), DELETE ON public.payload_locked_documents TO djs_product_editor;
GRANT SELECT (parent_id, path, jewelry_products_id, jewelry_scenes_id, jewelry_media_id) ON public.payload_locked_documents_rels TO djs_product_editor;
GRANT SELECT (id, currency), UPDATE (updated_at) ON public.store_currency TO djs_product_editor;
GRANT SELECT (id) ON public.jewelry_collections TO djs_product_editor;
GRANT SELECT (id, filename, width, height, owner_product_id, prefix, _objectkey, alt_fr, alt_ar), UPDATE (owner_product_id, updated_at) ON public.jewelry_media TO djs_product_editor;
GRANT SELECT (key) ON public.payload_kv TO djs_product_editor;
GRANT SELECT (id, product_id, approval_id, amount_minor) ON public.calculated_price_activations TO djs_product_editor;
-- The calculated-price publication: the rows checkCalculatedPublication, the screen's evaluator
-- (readCalculatedPriceState) and the publication trigger (djs_calc_price_publish) read, and their FOR SHARE row locks
-- (see the table above).
GRANT SELECT (email) ON public.users TO djs_product_editor;
GRANT SELECT (id, karat, revision, usd_per_gram, created_at, supersedes_id, superseded_at, created_by_id), UPDATE (updated_at)
  ON public.gold_quotes TO djs_product_editor;
GRANT SELECT (id, product_id, revision, supersedes_id, superseded_at, created_at, created_by_id, karat, gold_quote_id, quote_revision, quote_usd_per_gram,
  inputs, canonical_inputs, evidence, net_minor, tax_minor, gross_minor, below_valuation_basis, calculation_digest), UPDATE (updated_at)
  ON public.calculated_price_drafts TO djs_product_editor;
GRANT SELECT (id, product_id, draft_id, draft_revision, calculation_digest, line, identity_key, decision, making_scope, making_included_keys,
  evidence_reference, reason, reviewed_by_id, supersedes_id, superseded_at, created_at), UPDATE (updated_at)
  ON public.calculated_price_overlap_reviews TO djs_product_editor;
GRANT SELECT (id, product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat, quote_revision, quote_usd_per_gram, valuation_basis,
  exact_net, statement_version, acknowledged_by_id, created_at) ON public.calculated_price_basis_acknowledgements TO djs_product_editor;
GRANT SELECT (id, product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat, quote_revision, quote_usd_per_gram, pricing_currency,
  net_minor, tax_minor, gross_minor, tax_mode, tax_rate_percent, stated_jurisdiction, legal_tax_rule, below_valuation_basis, basis_acknowledgement_id,
  overlap_review_ids, selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor, selling_calculated_price_minor,
  selling_currency, statement_version, statement_digest, auth_signed_in_at, approved_by_id, supersedes_id, superseded_at, created_at), UPDATE (updated_at)
  ON public.calculated_price_approvals TO djs_product_editor;
GRANT USAGE ON SEQUENCE public._jewelry_products_v_id_seq, public._jewelry_products_v_locales_id_seq, public._jewelry_products_v_version_images_id_seq,
  public.jewelry_products_locales_id_seq, public.jewelry_scenes_rels_id_seq TO djs_product_editor;

-- ---------------------------------------------------------------------------
-- JavaScript semantics the rules depend on.

-- String.prototype.trim(): ECMAScript WhiteSpace and LineTerminator characters.
CREATE FUNCTION public.djs_editor_lifecycle_trim(p_value pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.btrim(p_value, E'\t\n\x0b\f\r                  　﻿')
$fn$;

-- String.prototype.length: UTF-16 code units (a character above U+FFFF counts twice).
CREATE FUNCTION public.djs_editor_lifecycle_length(p_value pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.char_length(p_value) + pg_catalog.char_length(pg_catalog.regexp_replace(p_value, E'[^\\U00010000-\\U0010FFFF]', '', 'g'))
$fn$;

-- Number.isSafeInteger(Number(value)) && value > 0, on the stored numeric (domain/active-price.ts isAmount).
CREATE FUNCTION public.djs_editor_lifecycle_amount(p_value pg_catalog.numeric) RETURNS pg_catalog.bool
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT coalesce(p_value > 0 AND p_value <= 9007199254740991 AND p_value = pg_catalog.trunc(p_value), false)
$fn$;

-- The operation clock (catalog-writes/shared.ts operationClock): milliseconds, strictly after the previous reading.
CREATE FUNCTION public.djs_editor_lifecycle_tick(p_last pg_catalog.timestamptz) RETURNS pg_catalog.timestamptz
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT greatest(pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()), p_last + pg_catalog.make_interval(secs => 0.001))
$fn$;

-- A new array row id as Payload's baseIDField makes one: a 24-hex ObjectId (4-byte seconds, then 8 random bytes), as
-- 020-draft-move.sql djs_editor_dm_object_id (this file is applied first).
CREATE FUNCTION public.djs_editor_lifecycle_object_id() RETURNS pg_catalog.text
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.right(pg_catalog.lpad(pg_catalog.to_hex(pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()))::pg_catalog.int8), 8, '0'), 8)
    || pg_catalog.substr(s.h, 1, 12) || pg_catalog.substr(s.h, 14, 3) || pg_catalog.substr(s.h, 18, 1)
  FROM (SELECT pg_catalog.replace(pg_catalog.gen_random_uuid()::pg_catalog.text, '-', '') AS h) s
$fn$;

-- ---------------------------------------------------------------------------
-- Reads.

-- The newest updated_at the product holds (main row and versions): the clock's floor. Unreadable when one is infinite
-- (Payload's date transform throws there) or past year 9999 (the reference cannot parse it).
CREATE FUNCTION public.djs_editor_lifecycle_floor(p_product pg_catalog.int4) RETURNS pg_catalog.timestamptz
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_stamp pg_catalog.timestamptz; v_finite pg_catalog.bool;
BEGIN
  SELECT pg_catalog.max(s.t), pg_catalog.bool_and(pg_catalog.isfinite(s.t)) INTO v_stamp, v_finite FROM (
    SELECT m.updated_at AS t FROM public.jewelry_products m WHERE m.id = p_product
    UNION ALL SELECT v.updated_at FROM public._jewelry_products_v v WHERE v.parent_id = p_product) s;
  IF v_finite IS DISTINCT FROM true OR v_stamp >= '10000-01-01 00:00:00+00'::pg_catalog.timestamptz THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  RETURN v_stamp;
END
$fn$;

-- getLatestCollectionVersion: the latest-flagged version with the greatest updated_at; NULL when the main row is the base.
CREATE FUNCTION public.djs_editor_lifecycle_latest(p_product pg_catalog.int4) RETURNS pg_catalog.int4
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT v.id FROM public._jewelry_products_v v WHERE v.parent_id = p_product AND v.latest = true
  ORDER BY v.updated_at DESC, v.created_at DESC, v.id DESC LIMIT 1
$fn$;

-- The fields the hook reads of a version of the product (p_version) or of its main row (p_version NULL). `finite` is false
-- when a timestamp is infinite (refused by the callers).
CREATE FUNCTION public.djs_editor_lifecycle_row(p_product pg_catalog.int4, p_version pg_catalog.int4,
  OUT version_id pg_catalog.int4, OUT stable_id pg_catalog.text, OUT slug pg_catalog.text, OUT collection pg_catalog.int4, OUT scene pg_catalog.int4,
  OUT scene_order pg_catalog.numeric, OUT primary_media pg_catalog.int4, OUT price_minor pg_catalog.numeric, OUT currency pg_catalog.text,
  OUT status pg_catalog.text, OUT pricing_method pg_catalog.text, OUT custom_price_minor pg_catalog.numeric, OUT custom_price_reason pg_catalog.text,
  OUT calculated_price_minor pg_catalog.numeric, OUT calculated_activation pg_catalog.int4, OUT finite pg_catalog.bool)
RETURNS SETOF record LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT v.id, v.version_stable_id::pg_catalog.text, v.version_slug::pg_catalog.text, v.version_collection_id, v.version_scene_id, v.version_scene_order,
    v.version_primary_media_id, v.version_price_minor, v.version_currency::pg_catalog.text, v.version__status::pg_catalog.text,
    v.version_pricing_method::pg_catalog.text, v.version_custom_price_minor, v.version_custom_price_reason::pg_catalog.text,
    v.version_calculated_price_minor, v.version_calculated_activation_id,
    (pg_catalog.isfinite(v.updated_at) AND pg_catalog.isfinite(v.created_at) AND coalesce(pg_catalog.isfinite(v.version_updated_at), true)
      AND coalesce(pg_catalog.isfinite(v.version_created_at), true))
  FROM public._jewelry_products_v v WHERE p_version IS NOT NULL AND v.id = p_version AND v.parent_id = p_product
  UNION ALL
  SELECT NULL::pg_catalog.int4, m.stable_id::pg_catalog.text, m.slug::pg_catalog.text, m.collection_id, m.scene_id, m.scene_order, m.primary_media_id,
    m.price_minor, m.currency::pg_catalog.text, m._status::pg_catalog.text, m.pricing_method::pg_catalog.text, m.custom_price_minor,
    m.custom_price_reason::pg_catalog.text, m.calculated_price_minor, m.calculated_activation_id,
    (pg_catalog.isfinite(m.updated_at) AND pg_catalog.isfinite(m.created_at))
  FROM public.jewelry_products m WHERE p_version IS NULL AND m.id = p_product
$fn$;

-- product-photos.ts photoRows on the image rows of a version (or of the main row, p_version NULL), in their order: rows
-- whose photo is gone are left out; an alt text is trimmed, and empty is none.
CREATE FUNCTION public.djs_editor_lifecycle_photos(p_product pg_catalog.int4, p_version pg_catalog.int4,
  OUT media pg_catalog.int4[], OUT alt_fr pg_catalog.text[], OUT alt_ar pg_catalog.text[])
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_version IS NULL THEN
    SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_fr), '') ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_ar), '') ORDER BY i._order, i.id)
    INTO media, alt_fr, alt_ar FROM public.jewelry_products_images i WHERE i._parent_id = p_product AND i.media_id IS NOT NULL;
  ELSE
    SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_fr), '') ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_ar), '') ORDER BY i._order, i.id)
    INTO media, alt_fr, alt_ar FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_version AND i.media_id IS NOT NULL;
  END IF;
  media := coalesce(media, '{}'); alt_fr := coalesce(alt_fr, '{}'); alt_ar := coalesce(alt_ar, '{}');
END
$fn$;

-- product-photos.ts isPhotoReferenced: another product's main row or version uses the photo (primary or image row), as
-- 020-draft-move.sql djs_editor_dm_referenced (this file is applied first).
CREATE FUNCTION public.djs_editor_lifecycle_referenced(p_media pg_catalog.int4, p_product pg_catalog.int4) RETURNS pg_catalog.bool
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.jewelry_products m WHERE m.primary_media_id = p_media AND m.id <> p_product)
    OR EXISTS (SELECT 1 FROM public.jewelry_products_images i JOIN public.jewelry_products m ON m.id = i._parent_id WHERE i.media_id = p_media AND m.id <> p_product)
    OR EXISTS (SELECT 1 FROM public._jewelry_products_v v WHERE v.version_primary_media_id = p_media AND v.parent_id IS DISTINCT FROM p_product)
    OR EXISTS (SELECT 1 FROM public._jewelry_products_v_version_images i JOIN public._jewelry_products_v v ON v.id = i._parent_id
      WHERE i.media_id = p_media AND v.parent_id IS DISTINCT FROM p_product)
$fn$;

-- The hook's localizedValue: the latest draft's text in `p_locale` (findByID draft: true, no fallback), trimmed; '' when none.
CREATE FUNCTION public.djs_editor_lifecycle_draft_texts(p_product pg_catalog.int4, p_locale pg_catalog.text, OUT name pg_catalog.text, OUT description pg_catalog.text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_chosen pg_catalog.int4;
BEGIN
  SELECT c.id INTO v_chosen FROM public._jewelry_products_v c JOIN public.jewelry_products m ON m.id = c.parent_id
  WHERE m.id = p_product AND c.version__status = 'draft' AND (c.updated_at > m.updated_at OR c.latest = true)
  ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC LIMIT 1;
  IF v_chosen IS NOT NULL THEN
    SELECT l.version_name::pg_catalog.text, l.version_description::pg_catalog.text INTO name, description
    FROM public._jewelry_products_v_locales l WHERE l._parent_id = v_chosen AND l._locale::pg_catalog.text = p_locale;
  ELSE
    SELECT l.name::pg_catalog.text, l.description::pg_catalog.text INTO name, description
    FROM public.jewelry_products_locales l WHERE l._parent_id = p_product AND l._locale::pg_catalog.text = p_locale;
  END IF;
  name := coalesce(public.djs_editor_lifecycle_trim(name), '');
  description := coalesce(public.djs_editor_lifecycle_trim(description), '');
END
$fn$;

-- calculated-price-approvals.ts readCalculatedPriceState: everything the screen's evaluator reads for a
-- product, as JSON for the writer (djs_product_calculated_state; djs_product_activation_state in
-- 070-calculated-activation.sql). The same rows, order, columns and casts as the TypeScript reads; to_jsonb gives
-- timestamps as ISO 8601 text with their offset (the writer reads them back as dates), and the other columns as pg
-- returns them (numeric columns are cast to text, as there).
CREATE FUNCTION public.djs_editor_lifecycle_calculated_rows(p_product pg_catalog.int4) RETURNS pg_catalog.jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.jsonb_build_object(
    'drafts', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.id), '[]'::pg_catalog.jsonb) FROM (
      SELECT d.id, d.product_id, d.revision::pg_catalog.text AS revision, d.supersedes_id, d.superseded_at, d.created_at, d.created_by_id, u.email AS author_email,
        d.karat::pg_catalog.text AS karat, d.gold_quote_id, d.quote_revision::pg_catalog.text AS quote_revision, d.quote_usd_per_gram, d.inputs, d.canonical_inputs,
        d.evidence, d.net_minor, d.tax_minor, d.gross_minor, d.below_valuation_basis, d.calculation_digest
      FROM public.calculated_price_drafts d JOIN public.users u ON u.id = d.created_by_id WHERE d.product_id = p_product) t),
    'quotes', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.id), '[]'::pg_catalog.jsonb) FROM (
      SELECT q.id, q.karat::pg_catalog.text AS karat, q.revision::pg_catalog.text AS revision, q.usd_per_gram, q.created_at, q.supersedes_id, q.superseded_at,
        q.created_by_id, u.email AS author_email
      FROM public.gold_quotes q JOIN public.users u ON u.id = q.created_by_id) t),
    'reviews', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.id), '[]'::pg_catalog.jsonb) FROM (
      SELECT r.id, r.product_id, r.draft_id, r.draft_revision::pg_catalog.text AS draft_revision, r.calculation_digest, r.line::pg_catalog.text AS line, r.identity_key,
        r.decision::pg_catalog.text AS decision, r.making_scope::pg_catalog.text AS making_scope, r.making_included_keys, r.evidence_reference, r.reason, r.reviewed_by_id,
        u.email AS author_email, r.supersedes_id, r.superseded_at, r.created_at
      FROM public.calculated_price_overlap_reviews r JOIN public.users u ON u.id = r.reviewed_by_id WHERE r.product_id = p_product) t),
    'acknowledgements', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.id), '[]'::pg_catalog.jsonb) FROM (
      SELECT a.id, a.product_id, a.draft_id, a.draft_revision::pg_catalog.text AS draft_revision, a.calculation_digest, a.gold_quote_id, a.quote_karat::pg_catalog.text AS quote_karat,
        a.quote_revision::pg_catalog.text AS quote_revision, a.quote_usd_per_gram, a.valuation_basis, a.exact_net, a.statement_version, a.acknowledged_by_id,
        u.email AS author_email, a.created_at
      FROM public.calculated_price_basis_acknowledgements a JOIN public.users u ON u.id = a.acknowledged_by_id WHERE a.product_id = p_product) t),
    'approvals', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.id), '[]'::pg_catalog.jsonb) FROM (
      SELECT p.id, p.product_id, p.draft_id, p.draft_revision::pg_catalog.text AS draft_revision, p.calculation_digest, p.gold_quote_id, p.quote_karat::pg_catalog.text AS quote_karat,
        p.quote_revision::pg_catalog.text AS quote_revision, p.quote_usd_per_gram, p.net_minor, p.tax_minor, p.gross_minor, p.tax_mode, p.tax_rate_percent,
        p.stated_jurisdiction, p.legal_tax_rule, p.below_valuation_basis, p.basis_acknowledgement_id, p.overlap_review_ids, p.selling_status,
        p.selling_pricing_method, p.selling_price_minor::pg_catalog.text AS selling_price_minor, p.selling_custom_price_minor::pg_catalog.text AS selling_custom_price_minor,
        p.selling_calculated_price_minor::pg_catalog.text AS selling_calculated_price_minor, p.selling_currency, p.statement_version, p.statement_digest,
        p.auth_signed_in_at, p.approved_by_id, u.email AS author_email, p.supersedes_id, p.superseded_at, p.created_at
      FROM public.calculated_price_approvals p JOIN public.users u ON u.id = p.approved_by_id WHERE p.product_id = p_product) t))
$fn$;

-- calculated-price-approvals.ts PRODUCT_FACTS_COLUMNS of the main row, as JSON (the evaluator's selling facts).
CREATE FUNCTION public.djs_editor_lifecycle_product_facts(p_product pg_catalog.int4) RETURNS pg_catalog.jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT pg_catalog.jsonb_build_object('status', m._status::pg_catalog.text, 'pricing_method', m.pricing_method::pg_catalog.text,
    'price_minor', m.price_minor::pg_catalog.text, 'custom_price_minor', m.custom_price_minor::pg_catalog.text, 'custom_price_reason', m.custom_price_reason,
    'calculated_price_minor', m.calculated_price_minor::pg_catalog.text, 'calculated_activation_id', m.calculated_activation_id, 'currency', m.currency::pg_catalog.text)
  FROM public.jewelry_products m WHERE m.id = p_product
$fn$;

-- calculated-price-activations.ts lockApprovalBinding, in its order: the approval's quote FOR SHARE, its
-- draft FOR SHARE (this product's, not superseded), the quote (active), its reviews FOR SHARE in id order (live, of the
-- draft), its acknowledgement (immutable, read without a lock) and the approval FOR SHARE (live). 'ok', or the first
-- binding that moved (the activation's status names).
CREATE FUNCTION public.djs_editor_lifecycle_binding(p_product pg_catalog.int4, p_approval pg_catalog.int4, p_draft pg_catalog.int4, p_quote pg_catalog.int4,
  p_review_ids pg_catalog.jsonb, p_acknowledgement pg_catalog.int4) RETURNS pg_catalog.text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_quote record; v_quote_found pg_catalog.bool; v_draft record; v_ids pg_catalog.int4[]; v_live pg_catalog.int8; v_ack pg_catalog.int4;
BEGIN
  SELECT q.superseded_at INTO v_quote FROM public.gold_quotes q WHERE q.id = p_quote FOR SHARE;
  v_quote_found := FOUND;
  SELECT d.product_id, d.superseded_at INTO v_draft FROM public.calculated_price_drafts d WHERE d.id = p_draft FOR SHARE;
  IF NOT FOUND OR v_draft.product_id IS DISTINCT FROM p_product OR v_draft.superseded_at IS NOT NULL THEN
    RETURN 'stale_draft';
  END IF;
  IF NOT v_quote_found OR v_quote.superseded_at IS NOT NULL THEN
    RETURN 'quote_changed';
  END IF;
  -- `Array.isArray(ids) ? ids : []`, then every id an integer row id (isId), at least one.
  IF p_review_ids IS NULL OR pg_catalog.jsonb_typeof(p_review_ids) <> 'array' OR pg_catalog.jsonb_array_length(p_review_ids) = 0
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_review_ids) e(v) WHERE pg_catalog.jsonb_typeof(e.v) <> 'number'
       OR (e.v #>> '{}')::pg_catalog.numeric <> pg_catalog.trunc((e.v #>> '{}')::pg_catalog.numeric)
       OR (e.v #>> '{}')::pg_catalog.numeric NOT BETWEEN 1 AND 2147483647) THEN
    RETURN 'reviews_changed';
  END IF;
  v_ids := ARRAY(SELECT (e.v #>> '{}')::pg_catalog.numeric::pg_catalog.int4 FROM pg_catalog.jsonb_array_elements(p_review_ids) WITH ORDINALITY AS e(v, n) ORDER BY e.n);
  PERFORM 1 FROM public.calculated_price_overlap_reviews r WHERE r.id = ANY (v_ids) ORDER BY r.id FOR SHARE;
  SELECT pg_catalog.count(*) INTO v_live FROM public.calculated_price_overlap_reviews r
  WHERE r.id = ANY (v_ids) AND r.draft_id IS NOT DISTINCT FROM p_draft AND r.superseded_at IS NULL;
  -- rows.length !== ids.length: a repeated id leaves fewer rows than ids.
  IF v_live <> pg_catalog.cardinality(v_ids) THEN
    RETURN 'reviews_changed';
  END IF;
  SELECT b.id INTO v_ack FROM public.calculated_price_basis_acknowledgements b WHERE b.draft_id = p_draft LIMIT 1;
  IF v_ack IS DISTINCT FROM p_acknowledgement THEN
    RETURN 'acknowledgement_changed';
  END IF;
  PERFORM 1 FROM public.calculated_price_approvals p WHERE p.id = p_approval AND p.superseded_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'approval_changed';
  END IF;
  RETURN 'ok';
END
$fn$;

-- checkCalculatedPublication, inside the publication's transaction under 207209, for the version
-- that would go on sale (`p_activation`, `p_amount`: its calculatedActivation and calculatedPriceMinor). The product
-- row and every binding are locked FOR SHARE, in every calculated-price writer's order, until the transaction ends.
-- o_outcome:
-- - 'republication': the main row already sells this activation at this amount (a content re-publication);
-- - 'refused': the activation is not this product's at this amount, or its approval or a binding moved;
-- - 'verdict': the database's checks pass; the screen's evaluator must also find the approval (o_approval) "Approuvé"
--   against the main row (the writer runs it, djs_product_calculated_state).
CREATE FUNCTION public.djs_editor_lifecycle_calculated(p_product pg_catalog.int4, p_activation pg_catalog.int4, p_amount pg_catalog.numeric,
  OUT o_outcome pg_catalog.text, OUT o_approval pg_catalog.int4)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_product record; v_amount pg_catalog.text; v_activation record; v_approval record;
BEGIN
  o_outcome := 'refused';
  SELECT m._status::pg_catalog.text AS status, m.pricing_method::pg_catalog.text AS pricing_method, m.calculated_price_minor, m.calculated_activation_id
  INTO v_product FROM public.jewelry_products m WHERE m.id = p_product FOR SHARE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- Number.isSafeInteger(amount) && amount > 0, then String(amount): the whole number without a fraction.
  IF p_activation IS NULL OR NOT public.djs_editor_lifecycle_amount(p_amount) THEN
    RETURN;
  END IF;
  v_amount := pg_catalog.trunc(p_amount)::pg_catalog.text;
  IF v_product.status = 'published' AND v_product.pricing_method = 'calculated' AND v_product.calculated_activation_id = p_activation
     AND v_product.calculated_price_minor::pg_catalog.text = v_amount THEN
    o_outcome := 'republication';
    RETURN;
  END IF;
  SELECT a.product_id, a.approval_id, a.amount_minor::pg_catalog.text AS amount_minor INTO v_activation FROM public.calculated_price_activations a WHERE a.id = p_activation;
  IF NOT FOUND OR v_activation.product_id IS DISTINCT FROM p_product OR v_activation.approval_id IS NULL OR v_activation.amount_minor <> v_amount THEN
    RETURN;
  END IF;
  PERFORM 1 FROM public.store_currency c WHERE c.id = 1 FOR SHARE;
  SELECT p.product_id, p.draft_id, p.gold_quote_id, p.gross_minor, p.overlap_review_ids, p.basis_acknowledgement_id INTO v_approval
  FROM public.calculated_price_approvals p WHERE p.id = v_activation.approval_id;
  IF NOT FOUND OR v_approval.product_id IS DISTINCT FROM p_product THEN
    RETURN;
  END IF;
  IF public.djs_editor_lifecycle_binding(p_product, v_activation.approval_id, v_approval.draft_id, v_approval.gold_quote_id, v_approval.overlap_review_ids,
       v_approval.basis_acknowledgement_id) <> 'ok' OR v_approval.gross_minor IS DISTINCT FROM v_amount THEN
    RETURN;
  END IF;
  o_outcome := 'verdict';
  o_approval := v_activation.approval_id;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Rules. Each returns a reason code (the reference's) or NULL.

-- The reference's draftSaveRefusal, first rules: the slug, the store currency, the written currency, the stored one.
CREATE FUNCTION public.djs_editor_lifecycle_currency_rules(p_slug pg_catalog.text, p_currency pg_catalog.text, p_base_price pg_catalog.numeric,
  p_base_custom pg_catalog.numeric, p_base_currency pg_catalog.text, p_store pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE
    WHEN p_slug IS NULL OR p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN 'product-slug-format'
    WHEN p_store IS NULL OR p_store NOT IN ('EUR', 'USD', 'AED', 'DZD') THEN 'product-store-currency-unavailable'
    WHEN p_currency IS NOT NULL AND p_currency <> p_store THEN 'product-currency-mismatch'
    WHEN (p_base_price IS NOT NULL OR p_base_custom IS NOT NULL) AND p_base_currency IS DISTINCT FROM p_store THEN 'product-stored-currency-mismatch'
  END
$fn$;

-- The reference's draftSaveRefusal, pricing rules, on the written document (a NULL method is invalid).
CREATE FUNCTION public.djs_editor_lifecycle_price_rules(p_method pg_catalog.text, p_custom pg_catalog.numeric, p_reason pg_catalog.text, p_price pg_catalog.numeric)
RETURNS pg_catalog.text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE
    WHEN p_method IS NULL OR p_method NOT IN ('fixed', 'custom', 'calculated') THEN 'product-pricing-method-invalid'
    WHEN p_reason IS NOT NULL AND public.djs_editor_lifecycle_length(p_reason) > 2000 THEN 'product-custom-reason-too-long'
    WHEN p_custom IS NOT NULL AND NOT public.djs_editor_lifecycle_amount(p_custom) THEN 'product-custom-price-invalid'
    WHEN p_custom IS NOT NULL AND (p_reason IS NULL OR public.djs_editor_lifecycle_trim(p_reason) = '') THEN 'product-custom-reason-required'
    WHEN p_price IS NOT NULL AND NOT public.djs_editor_lifecycle_amount(p_price) THEN 'product-price-invalid'
  END
$fn$;

-- domain/active-price.ts activePriceMinor: the price the version puts on sale, or NULL.
CREATE FUNCTION public.djs_editor_lifecycle_active_price(p_method pg_catalog.text, p_price pg_catalog.numeric, p_custom pg_catalog.numeric, p_reason pg_catalog.text,
  p_calculated pg_catalog.numeric, p_activation pg_catalog.int4) RETURNS pg_catalog.numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE coalesce(p_method, 'fixed')
    WHEN 'calculated' THEN CASE WHEN p_activation > 0 AND public.djs_editor_lifecycle_amount(p_calculated) THEN p_calculated END
    WHEN 'fixed' THEN CASE WHEN public.djs_editor_lifecycle_amount(p_price) THEN p_price END
    WHEN 'custom' THEN CASE WHEN public.djs_editor_lifecycle_amount(p_price) AND p_reason IS NOT NULL AND public.djs_editor_lifecycle_trim(p_reason) <> ''
      AND public.djs_editor_lifecycle_amount(p_custom) THEN p_custom END
  END
$fn$;

-- The hook's checks for a version going on sale (the reference's publicationRulesRefusal, then readinessRefusal):
-- custom pricing complete, the calculated price, then readiness. The slug, collection and scene are the written
-- document's, with the existing one's as fallback (the caller passes them merged). `p_fr_*` are the written French
-- locale row's texts (NULL: read through localizedValue); `p_media`, `p_alt_fr`, `p_alt_ar` are the photos the hook
-- settled on (djs_editor_lifecycle_photos of the merge base, or a restore's changed rows). `p_confirmed`: the
-- activation the writer's evaluator found "Approuvé" (djs_product_calculated_state), or NULL.
CREATE FUNCTION public.djs_editor_lifecycle_publication_rules(p_product pg_catalog.int4, p_slug pg_catalog.text, p_collection pg_catalog.int4,
  p_scene pg_catalog.int4, p_method pg_catalog.text, p_price pg_catalog.numeric, p_custom pg_catalog.numeric, p_reason pg_catalog.text,
  p_calculated pg_catalog.numeric, p_activation pg_catalog.int4, p_fr_name pg_catalog.text, p_fr_description pg_catalog.text,
  p_media pg_catalog.int4[], p_alt_fr pg_catalog.text[], p_alt_ar pg_catalog.text[], p_confirmed pg_catalog.int4) RETURNS pg_catalog.text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_active pg_catalog.numeric; v_method pg_catalog.text := coalesce(p_method, 'fixed');
  v_fr_name pg_catalog.text; v_fr_description pg_catalog.text; v_draft_name pg_catalog.text; v_draft_description pg_catalog.text;
  v_ar_name pg_catalog.text; v_ar_description pg_catalog.text; v_media pg_catalog.int4[] := coalesce(p_media, '{}');
  v_alt_fr pg_catalog.text[] := coalesce(p_alt_fr, '{}'); v_alt_ar pg_catalog.text[] := coalesce(p_alt_ar, '{}');
  v_available pg_catalog.bool; v_calculated record;
BEGIN
  v_active := public.djs_editor_lifecycle_active_price(p_method, p_price, p_custom, p_reason, p_calculated, p_activation);
  IF v_method = 'custom' AND v_active IS NULL THEN
    RETURN 'product-custom-pricing-incomplete';
  END IF;
  IF v_method = 'calculated' THEN
    -- P5-6: no active calculated price, a refusal of the database's checks, or an approval the writer's evaluator did
    -- not confirm: CALCULATED_PUBLICATION_REFUSAL. A content re-publication of the price on sale passes.
    IF v_active IS NULL THEN
      RETURN 'product-calculated-price-refused';
    END IF;
    SELECT * INTO v_calculated FROM public.djs_editor_lifecycle_calculated(p_product, p_activation, p_calculated);
    IF v_calculated.o_outcome = 'refused' OR (v_calculated.o_outcome = 'verdict' AND p_confirmed IS DISTINCT FROM p_activation) THEN
      RETURN 'product-calculated-price-refused';
    END IF;
  END IF;
  IF p_fr_name IS NULL OR p_fr_description IS NULL THEN
    SELECT t.name, t.description INTO v_draft_name, v_draft_description FROM public.djs_editor_lifecycle_draft_texts(p_product, 'fr') t;
  END IF;
  v_fr_name := CASE WHEN p_fr_name IS NOT NULL THEN public.djs_editor_lifecycle_trim(p_fr_name) ELSE v_draft_name END;
  v_fr_description := CASE WHEN p_fr_description IS NOT NULL THEN public.djs_editor_lifecycle_trim(p_fr_description) ELSE v_draft_description END;
  SELECT t.name, t.description INTO v_ar_name, v_ar_description FROM public.djs_editor_lifecycle_draft_texts(p_product, 'ar') t;
  IF p_slug IS NOT NULL AND p_slug ~ '^brouillon-[a-f0-9]{8}$' THEN
    RETURN 'product-final-reference-required';
  END IF;
  IF v_fr_name = '' THEN RETURN 'product-fr-name-required'; END IF;
  IF v_fr_description = '' THEN RETURN 'product-fr-description-required'; END IF;
  IF v_ar_name = '' THEN RETURN 'product-ar-name-required'; END IF;
  IF v_ar_description = '' THEN RETURN 'product-ar-description-required'; END IF;
  IF p_collection IS NULL OR p_scene IS NULL OR pg_catalog.cardinality(v_media) = 0 OR v_active IS NULL THEN
    RETURN 'product-publication-incomplete';
  END IF;
  -- Multi-argument unnest is FROM-clause syntax (ROWS FROM), not a callable function, so it cannot be schema-qualified;
  -- it resolves to pg_catalog.unnest through the function's search_path.
  v_available := EXISTS (SELECT 1 FROM public.jewelry_collections c WHERE c.id = p_collection)
    AND EXISTS (SELECT 1 FROM public.jewelry_scenes s WHERE s.id = p_scene)
    AND NOT EXISTS (
      SELECT 1 FROM unnest(v_media, v_alt_fr, v_alt_ar) AS p(media, alt_fr, alt_ar)
      LEFT JOIN public.jewelry_media m ON m.id = p.media
      WHERE NOT coalesce(m.filename IS NOT NULL AND m.filename <> '' AND m.width IS NOT NULL AND m.width <> 0 AND m.width <> 'NaN'::pg_catalog.numeric
        AND m.height IS NOT NULL AND m.height <> 0 AND m.height <> 'NaN'::pg_catalog.numeric AND p.alt_fr IS NOT NULL AND p.alt_ar IS NOT NULL, false));
  IF NOT v_available THEN
    RETURN 'product-publication-unavailable';
  END IF;
  RETURN NULL;
END
$fn$;

-- What the validators of a non-draft write check beyond the hook (current locale, French, only), on the merge base and
-- its raw image rows (`p_version`, NULL: the main row's). The slug path answers as a duplicate slug, as the route does.
CREATE FUNCTION public.djs_editor_lifecycle_validation(p_product pg_catalog.int4, p_version pg_catalog.int4, p_stable pg_catalog.text, p_slug pg_catalog.text,
  p_fr_name pg_catalog.text, p_fr_description pg_catalog.text, p_scene_order pg_catalog.numeric, p_calculated pg_catalog.numeric) RETURNS pg_catalog.text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_count pg_catalog.int8; v_bad pg_catalog.bool;
BEGIN
  IF p_slug IS NULL OR p_slug = '' OR public.djs_editor_lifecycle_length(p_slug) > 40000 THEN
    RETURN 'product-slug-taken';
  END IF;
  IF p_version IS NULL THEN
    SELECT pg_catalog.count(*), pg_catalog.bool_or(i.media_id IS NULL OR public.djs_editor_lifecycle_length(i.alt_fr) > 40000 OR public.djs_editor_lifecycle_length(i.alt_ar) > 40000)
    INTO v_count, v_bad FROM public.jewelry_products_images i WHERE i._parent_id = p_product;
  ELSE
    SELECT pg_catalog.count(*), pg_catalog.bool_or(i.media_id IS NULL OR public.djs_editor_lifecycle_length(i.alt_fr) > 40000 OR public.djs_editor_lifecycle_length(i.alt_ar) > 40000)
    INTO v_count, v_bad FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_version;
  END IF;
  IF public.djs_editor_lifecycle_length(p_stable) > 40000 OR public.djs_editor_lifecycle_length(p_fr_name) > 40000
     OR public.djs_editor_lifecycle_length(p_fr_description) > 40000 OR p_scene_order < 0 OR p_calculated < 1 OR v_count > 10 OR v_bad THEN
    RETURN 'product-fields-invalid';
  END IF;
  RETURN NULL;
END
$fn$;

-- product-photos.ts applyPhotoRules for a draft restore (Payload's restoreVersion: `incoming` is the restored
-- version, `existing` the merge base `p_base`, NULL for the main row), in its order:
-- 1. saved = photoRows of the merge base; listed = photoRows of the restored rows (a row whose photo is gone is left
--    out, alt texts trimmed, empty is none). The same rows and the same primary photo: nothing written (o_written false);
-- 2. rows changed: a restored row without its photo refuses 'product-photo-unavailable'; the rows are the listed ones
--    (their row ids kept). Only the primary photo changed: rowsForPrimary (the primary photo first: a saved row, or a
--    new row without alt texts; no primary photo drops the first saved row);
-- 3. checkRows: at most 10, each photo once, alt texts of at most 200 characters;
-- 4. the photos new to the product: in 'write' mode their /admin edit locks are removed, then their media rows are locked
--    FOR UPDATE in ascending id order, as 020-draft-move.sql does; then, in the rows' order: the row, its file
--    name and the deletion journal ('product-photo-unavailable'), the writer's confirmation of that very file name
--    ('product-photo-storage-unavailable'), then free or already this product's ('product-photo-owned'). A row the
--    primary photo added takes that photo's own alt texts.
-- 'files' mode (djs_product_restore_photo_files): no lock and no write; o_files_* are the photos whose stored file the
-- writer must check, in order, ending where the restore refuses (o_files_last: refused as owned after its file).
-- o_reason: the first refusal, or NULL. o_media, o_alt_fr, o_alt_ar, o_row_ids (NULL: a new row id): the rows to
-- write; o_fresh: the photos new to the product, in the rows' order (claimPhotos), o_storage: whether each one is held
-- by object storage (a claim the database cannot make).
CREATE FUNCTION public.djs_editor_lifecycle_restore_photos(p_product pg_catalog.int4, p_version pg_catalog.int4, p_base pg_catalog.int4, p_mode pg_catalog.text,
  p_checked_media pg_catalog.int4[], p_checked_files pg_catalog.text[],
  OUT o_reason pg_catalog.text, OUT o_written pg_catalog.bool, OUT o_media pg_catalog.int4[], OUT o_alt_fr pg_catalog.text[], OUT o_alt_ar pg_catalog.text[],
  OUT o_row_ids pg_catalog.text[], OUT o_fresh pg_catalog.int4[], OUT o_storage pg_catalog.bool[], OUT o_files_media pg_catalog.int4[],
  OUT o_files_names pg_catalog.text[], OUT o_files_last pg_catalog.bool[])
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_saved_media pg_catalog.int4[]; v_saved_fr pg_catalog.text[]; v_saved_ar pg_catalog.text[]; v_saved_ids pg_catalog.text[];
  v_list_count pg_catalog.int8; v_list_media pg_catalog.int4[]; v_list_fr pg_catalog.text[]; v_list_ar pg_catalog.text[]; v_list_ids pg_catalog.text[];
  v_primary pg_catalog.int4; v_base_primary pg_catalog.int4; v_images_written pg_catalog.bool; v_at pg_catalog.int4;
  v_ascending pg_catalog.int4[]; v_found pg_catalog.bool[] := '{}'; v_file pg_catalog.text[] := '{}'; v_holder pg_catalog.int4[] := '{}';
  v_media_fr pg_catalog.text[] := '{}'; v_media_ar pg_catalog.text[] := '{}'; v_held pg_catalog.bool[] := '{}';
  v_media record; v_id pg_catalog.int4; v_k pg_catalog.int4; v_i pg_catalog.int4; v_free pg_catalog.bool;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('files', 'write') OR p_version IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  o_written := false; o_fresh := '{}'; o_storage := '{}'; o_files_media := '{}'; o_files_names := '{}'; o_files_last := '{}';
  IF p_base IS NULL THEN
    SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id), pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_fr), '') ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_ar), '') ORDER BY i._order, i.id), pg_catalog.array_agg(i.id::pg_catalog.text ORDER BY i._order, i.id)
    INTO v_saved_media, v_saved_fr, v_saved_ar, v_saved_ids FROM public.jewelry_products_images i WHERE i._parent_id = p_product AND i.media_id IS NOT NULL;
    SELECT m.primary_media_id INTO v_base_primary FROM public.jewelry_products m WHERE m.id = p_product;
  ELSE
    SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id), pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_fr), '') ORDER BY i._order, i.id),
      pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_ar), '') ORDER BY i._order, i.id),
      pg_catalog.array_agg(coalesce(nullif(i._uuid, ''), i.id::pg_catalog.text) ORDER BY i._order, i.id)
    INTO v_saved_media, v_saved_fr, v_saved_ar, v_saved_ids FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_base AND i.media_id IS NOT NULL;
    SELECT v.version_primary_media_id INTO v_base_primary FROM public._jewelry_products_v v WHERE v.id = p_base;
  END IF;
  v_saved_media := coalesce(v_saved_media, '{}'); v_saved_fr := coalesce(v_saved_fr, '{}'); v_saved_ar := coalesce(v_saved_ar, '{}'); v_saved_ids := coalesce(v_saved_ids, '{}');
  SELECT pg_catalog.count(*) INTO v_list_count FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_version;
  SELECT pg_catalog.array_agg(i.media_id ORDER BY i._order, i.id), pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_fr), '') ORDER BY i._order, i.id),
    pg_catalog.array_agg(nullif(public.djs_editor_lifecycle_trim(i.alt_ar), '') ORDER BY i._order, i.id),
    pg_catalog.array_agg(coalesce(nullif(i._uuid, ''), i.id::pg_catalog.text) ORDER BY i._order, i.id)
  INTO v_list_media, v_list_fr, v_list_ar, v_list_ids FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_version AND i.media_id IS NOT NULL;
  v_list_media := coalesce(v_list_media, '{}'); v_list_fr := coalesce(v_list_fr, '{}'); v_list_ar := coalesce(v_list_ar, '{}'); v_list_ids := coalesce(v_list_ids, '{}');
  SELECT v.version_primary_media_id INTO v_primary FROM public._jewelry_products_v v WHERE v.id = p_version;

  -- 1. sameRows(listed, saved), then the primary photo.
  v_images_written := NOT (v_list_media = v_saved_media AND v_list_fr IS NOT DISTINCT FROM v_saved_fr AND v_list_ar IS NOT DISTINCT FROM v_saved_ar);
  IF NOT v_images_written AND v_primary IS NOT DISTINCT FROM v_base_primary THEN
    RETURN;
  END IF;
  o_written := true;
  -- 2. The rows.
  IF v_images_written THEN
    IF pg_catalog.cardinality(v_list_media) <> v_list_count THEN
      o_reason := 'product-photo-unavailable';
      RETURN;
    END IF;
    o_media := v_list_media; o_alt_fr := v_list_fr; o_alt_ar := v_list_ar; o_row_ids := v_list_ids;
  ELSIF v_primary IS NULL THEN
    o_media := v_saved_media[2:]; o_alt_fr := v_saved_fr[2:]; o_alt_ar := v_saved_ar[2:]; o_row_ids := v_saved_ids[2:];
  ELSE
    v_at := pg_catalog.array_position(v_saved_media, v_primary);
    IF v_at IS NULL THEN
      o_media := ARRAY[v_primary] || v_saved_media; o_alt_fr := ARRAY[NULL::pg_catalog.text] || v_saved_fr;
      o_alt_ar := ARRAY[NULL::pg_catalog.text] || v_saved_ar; o_row_ids := ARRAY[NULL::pg_catalog.text] || v_saved_ids;
    ELSE
      o_media := ARRAY[v_primary] || v_saved_media[:v_at - 1] || v_saved_media[v_at + 1:];
      o_alt_fr := ARRAY[v_saved_fr[v_at]] || v_saved_fr[:v_at - 1] || v_saved_fr[v_at + 1:];
      o_alt_ar := ARRAY[v_saved_ar[v_at]] || v_saved_ar[:v_at - 1] || v_saved_ar[v_at + 1:];
      o_row_ids := ARRAY[v_saved_ids[v_at]] || v_saved_ids[:v_at - 1] || v_saved_ids[v_at + 1:];
    END IF;
  END IF;
  o_media := coalesce(o_media, '{}'); o_alt_fr := coalesce(o_alt_fr, '{}'); o_alt_ar := coalesce(o_alt_ar, '{}'); o_row_ids := coalesce(o_row_ids, '{}');
  -- 3. checkRows, in its order.
  IF pg_catalog.cardinality(o_media) > 10 THEN
    o_reason := 'product-photo-limit';
    RETURN;
  END IF;
  IF (SELECT pg_catalog.count(DISTINCT x) FROM pg_catalog.unnest(o_media) x) <> pg_catalog.cardinality(o_media) THEN
    o_reason := 'product-photo-duplicate';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(o_alt_fr || o_alt_ar) x WHERE public.djs_editor_lifecycle_length(x) > 200) THEN
    o_reason := 'product-photo-description-too-long';
    RETURN;
  END IF;
  -- 4. The photos new to the product, in the rows' order; locked in ascending order before any check.
  o_fresh := ARRAY(SELECT t.m FROM pg_catalog.unnest(o_media) WITH ORDINALITY AS t(m, n) WHERE NOT (t.m = ANY (v_saved_media)) ORDER BY t.n);
  v_ascending := ARRAY(SELECT x FROM pg_catalog.unnest(o_fresh) x ORDER BY x);
  IF p_mode = 'write' THEN
    FOREACH v_id IN ARRAY v_ascending LOOP
      DELETE FROM public.payload_locked_documents d WHERE d.id IN (
        SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_media_id = v_id);
    END LOOP;
  END IF;
  FOREACH v_id IN ARRAY v_ascending LOOP
    IF p_mode = 'write' THEN
      SELECT md.filename, md.owner_product_id, md.prefix, md._objectkey, md.alt_fr, md.alt_ar INTO v_media FROM public.jewelry_media md WHERE md.id = v_id FOR UPDATE;
    ELSE
      SELECT md.filename, md.owner_product_id, md.prefix, md._objectkey, md.alt_fr, md.alt_ar INTO v_media FROM public.jewelry_media md WHERE md.id = v_id;
    END IF;
    v_found := pg_catalog.array_append(v_found, FOUND);
    v_file := pg_catalog.array_append(v_file, v_media.filename::pg_catalog.text);
    v_holder := pg_catalog.array_append(v_holder, v_media.owner_product_id);
    v_held := pg_catalog.array_append(v_held, coalesce(v_media.prefix, '') <> '' OR coalesce(v_media._objectkey, '') <> '');
    v_media_fr := pg_catalog.array_append(v_media_fr, nullif(public.djs_editor_lifecycle_trim(v_media.alt_fr), ''));
    v_media_ar := pg_catalog.array_append(v_media_ar, nullif(public.djs_editor_lifecycle_trim(v_media.alt_ar), ''));
  END LOOP;
  FOR v_k IN 1 .. coalesce(pg_catalog.cardinality(o_fresh), 0) LOOP
    v_id := o_fresh[v_k];
    v_i := pg_catalog.array_position(v_ascending, v_id);
    IF NOT v_found[v_i] OR coalesce(v_file[v_i], '') = ''
       OR EXISTS (SELECT 1 FROM public.payload_kv kv WHERE kv.key = 'jewelry-media-delete:' || v_id::pg_catalog.text) THEN
      o_reason := 'product-photo-unavailable';
      RETURN;
    END IF;
    v_free := CASE WHEN v_holder[v_i] IS NOT NULL THEN v_holder[v_i] = p_product ELSE NOT public.djs_editor_lifecycle_referenced(v_id, p_product) END;
    IF p_mode = 'files' THEN
      o_files_media := pg_catalog.array_append(o_files_media, v_id);
      o_files_names := pg_catalog.array_append(o_files_names, v_file[v_i]);
      o_files_last := pg_catalog.array_append(o_files_last, NOT v_free);
      IF NOT v_free THEN
        o_reason := 'product-photo-owned';
        RETURN;
      END IF;
    ELSE
      -- The writer's confirmation must name this very file (the digest of the file name read under the row lock).
      IF NOT EXISTS (SELECT 1 FROM ROWS FROM (pg_catalog.unnest(p_checked_media), pg_catalog.unnest(p_checked_files)) AS c(m, f)
          WHERE c.m = v_id AND c.f = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_file[v_i], 'UTF8')), 'hex')) THEN
        o_reason := 'product-photo-storage-unavailable';
        RETURN;
      END IF;
      IF NOT v_free THEN
        o_reason := 'product-photo-owned';
        RETURN;
      END IF;
    END IF;
    -- Only the primary photo was written: a photo it brings takes the photo's own alt texts.
    IF NOT v_images_written THEN
      v_at := pg_catalog.array_position(o_media, v_id);
      o_alt_fr[v_at] := v_media_fr[v_i];
      o_alt_ar[v_at] := v_media_ar[v_i];
    END IF;
    o_storage := pg_catalog.array_append(o_storage, v_held[v_i]);
  END LOOP;
END
$fn$;

-- The reference's databaseRefusal: the database's refusals of a lifecycle write, by SQLSTATE and constraint; NULL for
-- anything else.
CREATE FUNCTION public.djs_editor_lifecycle_database_refusal(p_state pg_catalog.text, p_constraint pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE
    WHEN p_state = '23514' AND p_constraint = 'djs_currency_guard' THEN 'product-currency-or-price-refused'
    WHEN p_state = '23514' AND p_constraint IN ('djs_calc_price_guard', 'djs_calc_price_publish') THEN 'product-calculated-price-refused'
    WHEN p_state = '23514' AND p_constraint = 'djs_calc_draft_guard' THEN 'product-calculated-drafts'
    -- handleUpsertError: a unique violation is a ValidationError on its field; the route answers 'slug' as a duplicate slug.
    WHEN p_state = '23505' AND p_constraint = 'jewelry_products_slug_idx' THEN 'product-slug-taken'
    WHEN p_state = '23505' THEN 'product-fields-invalid'
  END
$fn$;

-- ---------------------------------------------------------------------------
-- Writes.

-- The reference's syncSceneOrder: the scene's published products (main rows, at most 1000, newest first), ordered by
-- sceneOrder (NULL as 0), then slug, then that order; the scene's edit locks removed, its updated_at raised, its
-- orderedProducts rows rewritten 1…n. Returns the stamp used. Call it only while holding 207209.
CREATE FUNCTION public.djs_editor_lifecycle_scene_sync(p_scene pg_catalog.int4, p_last pg_catalog.timestamptz) RETURNS pg_catalog.timestamptz
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_order pg_catalog.int4[]; v_stamp pg_catalog.timestamptz;
BEGIN
  IF p_scene IS NULL THEN
    RETURN p_last;
  END IF;
  SELECT pg_catalog.array_agg(f.id ORDER BY coalesce(f.scene_order, 0), f.slug_key COLLATE "C", f.created_at DESC, f.id DESC) INTO v_order
  FROM (SELECT p.id, p.scene_order, coalesce(p.slug::pg_catalog.text, 'null') AS slug_key, p.created_at FROM public.jewelry_products p
        WHERE p.scene_id = p_scene AND p._status = 'published' ORDER BY p.created_at DESC, p.id DESC LIMIT 1000) f;
  DELETE FROM public.payload_locked_documents d WHERE d.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_scenes_id = p_scene);
  -- Payload's findByID of the scene throws when it is gone; a version naming it could not have been written.
  UPDATE public.jewelry_scenes s SET updated_at = greatest(public.djs_editor_lifecycle_tick(p_last), s.updated_at + pg_catalog.make_interval(secs => 0.001))
  WHERE s.id = p_scene RETURNING s.updated_at INTO v_stamp;
  IF v_stamp IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  DELETE FROM public.jewelry_scenes_rels r WHERE r.parent_id = p_scene AND r.path = 'orderedProducts';
  IF v_order IS NOT NULL THEN
    INSERT INTO public.jewelry_scenes_rels ("order", parent_id, path, jewelry_products_id)
    SELECT t.position::pg_catalog.int4, p_scene, 'orderedProducts', t.product FROM pg_catalog.unnest(v_order) WITH ORDINALITY AS t(product, position);
  END IF;
  RETURN v_stamp;
END
$fn$;

-- The reference's changePublication: `payload.update({ locale: 'fr', draft: false, data: { _status } })` after the
-- route's checks, for publish ('published') and hide ('draft'). Returns the main row's new updated_at.
-- 1. checkDocumentLockStatus: the product's /admin edit locks; then the clock floor;
-- 2. the merge base (latest-flagged version, or the main row), its French row, the store currency;
-- 3. the hook's rules for a write of `_status` alone, and for a publication its readiness rules;
-- 4. field validation; every refusal before the first write after the lock removal, which it rolls back;
-- 5. the main row takes the merge base with the store currency, the status, a new updated_at and the base's created_at;
--    its locale rows become the base's, its image rows the base's renumbered (keeping their array row ids);
-- 6. a version copied from the main row (version_updated_at = the main row's updated_at, its own created_at =
--    updated_at = a later reading, latest true), `latest` cleared on older versions;
-- 7. afterChange: claimPhotos changes nothing; the merge base's scene is synchronized.
-- p_collection: the collection move of a published product, `payload.update({ locale: 'fr', draft: false,
-- data: { collection, _status: 'published' } })` (moveProductsToCollection): the written collection, in the rules and
-- on the main row; NULL for publish and hide. p_confirmed: the activation the writer's evaluator confirmed.
CREATE FUNCTION public.djs_editor_lifecycle_publication(p_product pg_catalog.int4, p_target pg_catalog.text, p_collection pg_catalog.int4,
  p_confirmed pg_catalog.int4) RETURNS pg_catalog.timestamptz
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_last pg_catalog.timestamptz; v_latest pg_catalog.int4; v_base record; v_fr_name pg_catalog.text; v_fr_description pg_catalog.text;
  v_store pg_catalog.text; v_reason pg_catalog.text; v_stable pg_catalog.text; v_main_at pg_catalog.timestamptz; v_stamp pg_catalog.timestamptz;
  v_version pg_catalog.int4; v_count pg_catalog.int8; v_state pg_catalog.text; v_constraint pg_catalog.text; v_collection pg_catalog.int4;
  v_photos record;
BEGIN
  IF p_target IS NULL OR p_target NOT IN ('published', 'draft') OR (p_collection IS NOT NULL AND (p_collection <= 0 OR p_target <> 'published')) THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  DELETE FROM public.payload_locked_documents d WHERE d.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_products_id = p_product);
  v_last := public.djs_editor_lifecycle_floor(p_product);

  v_latest := public.djs_editor_lifecycle_latest(p_product);
  SELECT * INTO v_base FROM public.djs_editor_lifecycle_row(p_product, v_latest);
  IF NOT FOUND OR v_base.finite IS DISTINCT FROM true THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF v_latest IS NULL THEN
    SELECT l.name::pg_catalog.text, l.description::pg_catalog.text INTO v_fr_name, v_fr_description
    FROM public.jewelry_products_locales l WHERE l._parent_id = p_product AND l._locale = 'fr';
  ELSE
    SELECT l.version_name::pg_catalog.text, l.version_description::pg_catalog.text INTO v_fr_name, v_fr_description
    FROM public._jewelry_products_v_locales l WHERE l._parent_id = v_latest AND l._locale = 'fr';
  END IF;
  SELECT c.currency::pg_catalog.text INTO v_store FROM public.store_currency c WHERE c.id = 1;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;

  v_collection := coalesce(p_collection, v_base.collection);
  v_reason := coalesce(
    public.djs_editor_lifecycle_currency_rules(v_base.slug, v_base.currency, v_base.price_minor, v_base.custom_price_minor, v_base.currency, v_store),
    public.djs_editor_lifecycle_price_rules(v_base.pricing_method, v_base.custom_price_minor, v_base.custom_price_reason, v_base.price_minor));
  IF v_reason IS NULL AND p_target = 'published' THEN
    -- applyPhotoRules: nothing written, so the photos are the merge base's.
    SELECT * INTO v_photos FROM public.djs_editor_lifecycle_photos(p_product, v_latest);
    v_reason := public.djs_editor_lifecycle_publication_rules(p_product, v_base.slug, v_collection, v_base.scene, v_base.pricing_method, v_base.price_minor,
      v_base.custom_price_minor, v_base.custom_price_reason, v_base.calculated_price_minor, v_base.calculated_activation, v_fr_name, v_fr_description,
      v_photos.media, v_photos.alt_fr, v_photos.alt_ar, p_confirmed);
  END IF;
  v_stable := coalesce(nullif(v_base.stable_id, ''), 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::pg_catalog.text);
  IF v_reason IS NULL THEN
    v_reason := public.djs_editor_lifecycle_validation(p_product, v_latest, v_stable, v_base.slug, v_fr_name, v_fr_description, v_base.scene_order, v_base.calculated_price_minor);
  END IF;
  IF v_reason IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END IF;

  v_main_at := public.djs_editor_lifecycle_tick(v_last);
  BEGIN
    IF v_latest IS NULL THEN
      UPDATE public.jewelry_products m SET stable_id = v_stable, collection_id = v_collection, currency = v_store::public.enum_jewelry_products_currency,
        _status = p_target::public.enum_jewelry_products_status, updated_at = v_main_at
      WHERE m.id = p_product;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count <> 1 THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      UPDATE public.jewelry_products_images i SET _order = r.n
      FROM (SELECT x.id, pg_catalog.row_number() OVER (ORDER BY x._order, x.id) AS n FROM public.jewelry_products_images x WHERE x._parent_id = p_product) r
      WHERE i.id = r.id AND i._parent_id = p_product AND i._order IS DISTINCT FROM r.n;
    ELSE
      UPDATE public.jewelry_products m SET stable_id = v_stable, slug = x.version_slug, collection_id = v_collection, scene_id = x.version_scene_id,
        scene_order = x.version_scene_order, primary_media_id = x.version_primary_media_id, price_minor = x.version_price_minor,
        currency = v_store::public.enum_jewelry_products_currency, _status = p_target::public.enum_jewelry_products_status,
        pricing_method = x.version_pricing_method::pg_catalog.text::public.enum_jewelry_products_pricing_method, custom_price_minor = x.version_custom_price_minor,
        custom_price_reason = x.version_custom_price_reason, calculated_price_minor = x.version_calculated_price_minor,
        calculated_activation_id = x.version_calculated_activation_id, created_at = x.version_created_at, updated_at = v_main_at
      FROM public._jewelry_products_v x WHERE m.id = p_product AND x.id = v_latest AND x.parent_id = p_product;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count <> 1 THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      DELETE FROM public.jewelry_products_locales l WHERE l._parent_id = p_product;
      INSERT INTO public.jewelry_products_locales (name, description, _locale, _parent_id)
      SELECT l.version_name, l.version_description, l._locale, p_product FROM public._jewelry_products_v_locales l WHERE l._parent_id = v_latest ORDER BY l._locale, l.id;
      DELETE FROM public.jewelry_products_images i WHERE i._parent_id = p_product;
      INSERT INTO public.jewelry_products_images (_order, _parent_id, id, media_id, alt_fr, alt_ar)
      SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), p_product, coalesce(nullif(i._uuid, ''), i.id::pg_catalog.text), i.media_id, i.alt_fr, i.alt_ar
      FROM public._jewelry_products_v_version_images i WHERE i._parent_id = v_latest;
    END IF;
    v_stamp := public.djs_editor_lifecycle_tick(v_main_at);
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, snapshot,
      published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT m.id, m.stable_id, m.slug, m.collection_id, m.scene_id, m.scene_order, m.primary_media_id, m.price_minor,
      m.currency::pg_catalog.text::public.enum__jewelry_products_v_version_currency, m.updated_at, m.created_at,
      m._status::pg_catalog.text::public.enum__jewelry_products_v_version_status, v_stamp, v_stamp, NULL::pg_catalog.bool,
      NULL::public.enum__jewelry_products_v_published_locale, true, m.pricing_method::pg_catalog.text::public.enum__jewelry_products_v_version_pricing_method,
      m.custom_price_minor, m.custom_price_reason, m.calculated_price_minor, m.calculated_activation_id
    FROM public.jewelry_products m WHERE m.id = p_product RETURNING n.id INTO v_version;
    IF v_version IS NULL THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.name, l.description, l._locale, v_version FROM public.jewelry_products_locales l WHERE l._parent_id = p_product ORDER BY l._locale, l.id;
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_version, i.media_id, i.alt_fr, i.alt_ar, i.id
    FROM public.jewelry_products_images i WHERE i._parent_id = p_product;
    UPDATE public._jewelry_products_v v SET latest = false
    WHERE v.parent_id = p_product AND v.id <> v_version AND v.updated_at < v_stamp AND v.latest IS DISTINCT FROM false;
  EXCEPTION WHEN check_violation OR unique_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    v_reason := public.djs_editor_lifecycle_database_refusal(v_state, v_constraint);
    IF v_reason IS NULL THEN
      RAISE;
    END IF;
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END;
  -- afterChange: the scene of the written document (the previous document is the same merge base).
  PERFORM public.djs_editor_lifecycle_scene_sync(v_base.scene, v_stamp);
  RETURN v_main_at;
END
$fn$;

-- The reference's restoreUnderLock: restoreVersionOperation with draft: true, after the route's checks. No main-row
-- write and no product edit-lock removal. Returns the new version's updated_at.
-- 1. the clock floor; the restored version (all locales; a version without a French row is unreadable); the merge base;
-- 2. the hook's rules on the restored version against the merge base, under the restore context (the calculated
--    fields come back), the photo rules (djs_editor_lifecycle_restore_photos, with the writer's file
--    confirmations p_checked_*), the publication rules when the written status is published (the restored one, or the
--    merge base's when it has none), with p_confirmed for a calculated price;
-- 3. one new draft version: the restored fields, both locales, the store currency, and the images: the restored rows,
--    or the rows the photo rules wrote (primary photo = their first); version_updated_at = updated_at = one reading;
--    created_at the restored createdAt (that reading when NULL); `latest` cleared on older ones;
-- 4. afterChange: claimPhotos (each photo new to the product, in the rows' order), then the restored version's scene,
--    then the merge base's when it differs.
CREATE FUNCTION public.djs_editor_lifecycle_restore(p_product pg_catalog.int4, p_version pg_catalog.int4, p_confirmed pg_catalog.int4,
  p_checked_media pg_catalog.int4[], p_checked_files pg_catalog.text[]) RETURNS pg_catalog.timestamptz
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_last pg_catalog.timestamptz; v_restored record; v_base record; v_latest pg_catalog.int4; v_fr_name pg_catalog.text; v_fr_description pg_catalog.text;
  v_store pg_catalog.text; v_photos record; v_reason pg_catalog.text; v_stable pg_catalog.text; v_stamp pg_catalog.timestamptz;
  v_new pg_catalog.int4; v_state pg_catalog.text; v_constraint pg_catalog.text; v_settled record; v_k pg_catalog.int4;
BEGIN
  v_last := public.djs_editor_lifecycle_floor(p_product);
  SELECT * INTO v_restored FROM public.djs_editor_lifecycle_row(p_product, p_version);
  IF NOT FOUND OR v_restored.finite IS DISTINCT FROM true THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  SELECT l.version_name::pg_catalog.text, l.version_description::pg_catalog.text INTO v_fr_name, v_fr_description
  FROM public._jewelry_products_v_locales l WHERE l._parent_id = p_version AND l._locale = 'fr';
  IF NOT FOUND THEN
    -- restoreVersion sets isRestoringVersion: Payload would write a version without a French row (direct SQL only).
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  v_latest := public.djs_editor_lifecycle_latest(p_product);
  SELECT * INTO v_base FROM public.djs_editor_lifecycle_row(p_product, v_latest);
  IF NOT FOUND OR v_base.finite IS DISTINCT FROM true THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  SELECT c.currency::pg_catalog.text INTO v_store FROM public.store_currency c WHERE c.id = 1;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  -- restore.ts restoreRefusal, in the hook's order: stable id, currency rules, applyPhotoRules, price rules, publication.
  IF coalesce(v_base.stable_id, '') <> '' AND coalesce(v_restored.stable_id, '') <> '' AND v_restored.stable_id <> v_base.stable_id THEN
    v_reason := 'product-stable-id-changed';
  END IF;
  v_reason := coalesce(v_reason, public.djs_editor_lifecycle_currency_rules(coalesce(v_restored.slug, v_base.slug), v_restored.currency,
    v_base.price_minor, v_base.custom_price_minor, v_base.currency, v_store));
  IF v_reason IS NULL THEN
    SELECT * INTO v_photos FROM public.djs_editor_lifecycle_restore_photos(p_product, p_version, v_latest, 'write', p_checked_media, p_checked_files);
    v_reason := v_photos.o_reason;
  END IF;
  v_reason := coalesce(v_reason, public.djs_editor_lifecycle_price_rules(v_restored.pricing_method, v_restored.custom_price_minor,
    v_restored.custom_price_reason, v_restored.price_minor));
  -- The hook's `(incoming._status ?? existing._status) !== 'published'`, on the photos it settled on.
  IF v_reason IS NULL AND coalesce(v_restored.status, v_base.status) = 'published' THEN
    IF v_photos.o_written THEN
      SELECT v_photos.o_media AS media, v_photos.o_alt_fr AS alt_fr, v_photos.o_alt_ar AS alt_ar INTO v_settled;
    ELSE
      SELECT * INTO v_settled FROM public.djs_editor_lifecycle_photos(p_product, v_latest);
    END IF;
    v_reason := public.djs_editor_lifecycle_publication_rules(p_product, coalesce(v_restored.slug, v_base.slug),
      coalesce(v_restored.collection, v_base.collection), coalesce(v_restored.scene, v_base.scene), v_restored.pricing_method,
      v_restored.price_minor, v_restored.custom_price_minor, v_restored.custom_price_reason, v_restored.calculated_price_minor, v_restored.calculated_activation,
      v_fr_name, v_fr_description, v_settled.media, v_settled.alt_fr, v_settled.alt_ar, p_confirmed);
  END IF;
  IF v_reason IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END IF;
  v_stable := CASE WHEN coalesce(v_base.stable_id, '') <> '' THEN v_restored.stable_id ELSE 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::pg_catalog.text END;

  v_stamp := public.djs_editor_lifecycle_tick(v_last);
  BEGIN
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at, snapshot,
      published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT p_product, v_stable, r.version_slug, r.version_collection_id, r.version_scene_id, r.version_scene_order,
      CASE WHEN v_photos.o_written THEN v_photos.o_media[1] ELSE r.version_primary_media_id END, r.version_price_minor,
      v_store::public.enum__jewelry_products_v_version_currency, v_stamp, r.version_created_at, 'draft'::public.enum__jewelry_products_v_version_status,
      coalesce(r.version_created_at, v_stamp), v_stamp, NULL::pg_catalog.bool, NULL::public.enum__jewelry_products_v_published_locale, true,
      r.version_pricing_method, r.version_custom_price_minor, r.version_custom_price_reason, r.version_calculated_price_minor, r.version_calculated_activation_id
    FROM public._jewelry_products_v r WHERE r.id = p_version AND r.parent_id = p_product RETURNING n.id INTO v_new;
    IF v_new IS NULL THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.version_name, l.version_description, l._locale, v_new FROM public._jewelry_products_v_locales l WHERE l._parent_id = p_version ORDER BY l._locale, l.id;
    IF v_photos.o_written THEN
      -- applyPhotoRules' rows (incoming.images): their order, photos and alt texts; a row keeps its id, a new one gets one.
      INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
      SELECT t.n::pg_catalog.int4, v_new, t.m, t.f, t.a, coalesce(t.i, public.djs_editor_lifecycle_object_id())
      FROM ROWS FROM (pg_catalog.unnest(v_photos.o_media), pg_catalog.unnest(v_photos.o_alt_fr), pg_catalog.unnest(v_photos.o_alt_ar), pg_catalog.unnest(v_photos.o_row_ids))
        WITH ORDINALITY AS t(m, f, a, i, n);
    ELSE
      INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
      SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_new, i.media_id, i.alt_fr, i.alt_ar, coalesce(nullif(i._uuid, ''), i.id::pg_catalog.text)
      FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_version;
    END IF;
    UPDATE public._jewelry_products_v v SET latest = false
    WHERE v.parent_id = p_product AND v.id <> v_new AND v.updated_at < v_stamp AND v.latest IS DISTINCT FROM false;
  EXCEPTION WHEN check_violation OR unique_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    v_reason := public.djs_editor_lifecycle_database_refusal(v_state, v_constraint);
    IF v_reason IS NULL THEN
      RAISE;
    END IF;
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END;
  -- afterChange: claimPhotos (the photos new to the product, in the rows' order), then the scenes.
  v_last := v_stamp;
  IF v_photos.o_written THEN
    FOR v_k IN 1 .. coalesce(pg_catalog.cardinality(v_photos.o_fresh), 0) LOOP
      -- A photo held by object storage: Payload's media update goes through its storage adapter, which the database cannot.
      IF v_photos.o_storage[v_k] THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
      v_last := public.djs_editor_lifecycle_tick(v_last);
      UPDATE public.jewelry_media md SET owner_product_id = p_product, updated_at = v_last WHERE md.id = v_photos.o_fresh[v_k];
      IF NOT FOUND THEN
        PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
      END IF;
    END LOOP;
  END IF;
  v_last := public.djs_editor_lifecycle_scene_sync(v_restored.scene, v_last);
  IF v_base.scene IS DISTINCT FROM v_restored.scene THEN
    PERFORM public.djs_editor_lifecycle_scene_sync(v_base.scene, v_last);
  END IF;
  RETURN v_stamp;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Callable functions.

-- The read-only pass before a publication or a restore that may put a calculated price on sale:
-- authority, then 207209, then, without writing, the database's part of checkCalculatedPublication for the version that
-- would go on sale: the merge base (p_version NULL: publish), or the restored version when the restore runs the
-- publication rules (its status, or the merge base's, is published). It takes the same FOR SHARE locks as the
-- publication will, so the rows it answers stay as they are until the transaction ends. The answer is the evaluator's
-- input as JSON (the product, its main row's selling facts, the store currency, the activation and its approval, and
-- every row readCalculatedPriceState reads), or NULL when no verdict is needed: no calculated price on sale, the price
-- already on sale (a content re-publication), a refusal of the database's checks, a replay or reused key, a stale
-- revision. The writer runs the evaluator on the answer and passes the activation it found "Approuvé" as p_confirmed in
-- the same transaction; the publication (or restore) then decides, in the hook's order.
CREATE FUNCTION public.djs_product_calculated_state(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_version pg_catalog.int4) RETURNS pg_catalog.jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_latest pg_catalog.int4; v_base record; v_row record; v_calculated record; v_store pg_catalog.text;
BEGIN
  IF p_operation IS NULL OR p_operation::pg_catalog.text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_product IS NULL OR p_product <= 0 OR (p_version IS NOT NULL AND p_version <= 0) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- Outside the block below: a caught refusal must not release them.
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  -- V2-05 P1: a read under the grant of exactly this operation, product and revision (000 djs_grant_reads), never
  -- under one this transaction consumed for another product or operation.
  IF NOT public.djs_grant_reads(p_owner, p_session, p_operation, p_product, p_expected_revision, ARRAY['publish', 'restore']) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  IF EXISTS (SELECT 1 FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation)
     OR public.djs_editor_revision(p_product) IS DISTINCT FROM p_expected_revision THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_latest := public.djs_editor_lifecycle_latest(p_product);
    SELECT * INTO v_base FROM public.djs_editor_lifecycle_row(p_product, v_latest);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p_version IS NULL THEN
      v_row := v_base;
    ELSE
      SELECT * INTO v_row FROM public.djs_editor_lifecycle_row(p_product, p_version);
      IF NOT FOUND OR v_row.version_id IS NULL OR coalesce(v_row.status, v_base.status) IS DISTINCT FROM 'published' THEN
        RETURN NULL;
      END IF;
    END IF;
    IF coalesce(v_row.pricing_method, 'fixed') <> 'calculated'
       OR public.djs_editor_lifecycle_active_price(v_row.pricing_method, v_row.price_minor, v_row.custom_price_minor, v_row.custom_price_reason,
         v_row.calculated_price_minor, v_row.calculated_activation) IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_calculated FROM public.djs_editor_lifecycle_calculated(p_product, v_row.calculated_activation, v_row.calculated_price_minor);
    IF v_calculated.o_outcome IS DISTINCT FROM 'verdict' THEN
      RETURN NULL;
    END IF;
    SELECT c.currency::pg_catalog.text INTO v_store FROM public.store_currency c WHERE c.id = 1;
    RETURN pg_catalog.jsonb_build_object('productId', p_product, 'activationId', v_row.calculated_activation, 'approvalId', v_calculated.o_approval,
      'product', public.djs_editor_lifecycle_product_facts(p_product), 'storeCurrency', v_store, 'rows', public.djs_editor_lifecycle_calculated_rows(p_product));
  EXCEPTION WHEN SQLSTATE 'DJ001' OR SQLSTATE 'DJ003' OR SQLSTATE 'DJ004' OR SQLSTATE 'DJ005' OR SQLSTATE 'DJ006' OR SQLSTATE 'DJ007' THEN
    RETURN NULL;
  END;
END
$fn$;

-- POST /manager/api/products/:id/publish { action: 'publish' }: the route's findByID({ draft: true }) is begin's
-- existence check, under 207209; then the publication write. p_confirmed: the activation the writer's evaluator found
-- "Approuvé" on djs_product_calculated_state's answer in this transaction (NULL when it answered none).
CREATE FUNCTION public.djs_product_publish(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_confirmed pg_catalog.int4)
RETURNS TABLE(replayed pg_catalog.bool, revision pg_catalog.text, updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_fingerprint pg_catalog.text; v_begin record; v_done record; v_written pg_catalog.timestamptz;
BEGIN
  v_fingerprint := public.djs_editor_fingerprint('publish', p_product, p_expected_revision, '{}'::pg_catalog.jsonb);
  SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'publish', p_product, p_expected_revision, v_fingerprint);
  IF v_begin.replay THEN
    IF v_begin.revision IS NULL OR v_begin.result_updated_at IS NULL OR v_begin.product_deleted IS DISTINCT FROM false THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    RETURN QUERY SELECT true, v_begin.revision, v_begin.result_updated_at;
    RETURN;
  END IF;
  v_written := public.djs_editor_lifecycle_publication(p_product, 'published', NULL, p_confirmed);
  SELECT * INTO v_done FROM public.djs_editor_complete(p_owner, p_operation, 'publish', p_product, v_fingerprint, v_begin.revision, v_written, false);
  RETURN QUERY SELECT false, v_done.revision, v_done.result_updated_at;
END
$fn$;

-- The same route with { action: 'hide' }: the route's two findByID checks under 207209 (the product exists; only a
-- published main row can be hidden), then the publication write with `_status` 'draft'.
CREATE FUNCTION public.djs_product_hide(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text)
RETURNS TABLE(replayed pg_catalog.bool, revision pg_catalog.text, updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_fingerprint pg_catalog.text; v_begin record; v_done record; v_written pg_catalog.timestamptz;
BEGIN
  v_fingerprint := public.djs_editor_fingerprint('hide', p_product, p_expected_revision, '{}'::pg_catalog.jsonb);
  SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'hide', p_product, p_expected_revision, v_fingerprint);
  IF v_begin.replay THEN
    IF v_begin.revision IS NULL OR v_begin.result_updated_at IS NULL OR v_begin.product_deleted IS DISTINCT FROM false THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    RETURN QUERY SELECT true, v_begin.revision, v_begin.result_updated_at;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jewelry_products m WHERE m.id = p_product AND m._status = 'published') THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-not-published');
  END IF;
  v_written := public.djs_editor_lifecycle_publication(p_product, 'draft', NULL, NULL);
  SELECT * INTO v_done FROM public.djs_editor_complete(p_owner, p_operation, 'hide', p_product, v_fingerprint, v_begin.revision, v_written, false);
  RETURN QUERY SELECT false, v_done.revision, v_done.result_updated_at;
END
$fn$;

-- DELETE /manager/api/products/:id: deleteNeverPublishedDraft, its eligibility decided under 207209 (isNeverPublished:
-- the main row is not published and no retained version is; hasCalculatedDrafts), then payload.delete: the edit locks,
-- every version, the main row (its locale, image, scene-order and lock rows cascade; its photos' owner is cleared by
-- the foreign key: released, never deleted), then afterDelete's scene synchronization of the deleted row's scene.
-- The payload_preferences row Payload's delete removes is left (the native collection delete leaves its own).
CREATE FUNCTION public.djs_product_delete_draft(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text)
RETURNS TABLE(replayed pg_catalog.bool, deleted pg_catalog.bool)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_fingerprint pg_catalog.text; v_begin record; v_status pg_catalog.text; v_scene pg_catalog.int4; v_count pg_catalog.int8;
  v_state pg_catalog.text; v_constraint pg_catalog.text; v_reason pg_catalog.text;
BEGIN
  v_fingerprint := public.djs_editor_fingerprint('delete', p_product, p_expected_revision, '{}'::pg_catalog.jsonb);
  SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'delete', p_product, p_expected_revision, v_fingerprint);
  IF v_begin.replay THEN
    IF v_begin.revision IS NOT NULL OR v_begin.result_updated_at IS NOT NULL OR v_begin.product_deleted IS DISTINCT FROM true THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    RETURN QUERY SELECT true, true;
    RETURN;
  END IF;
  SELECT m._status::pg_catalog.text INTO v_status FROM public.jewelry_products m WHERE m.id = p_product;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF v_status = 'published' OR EXISTS (SELECT 1 FROM public._jewelry_products_v v WHERE v.parent_id = p_product AND v.version__status = 'published') THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-ever-published');
  END IF;
  IF EXISTS (SELECT 1 FROM public.calculated_price_drafts d WHERE d.product_id = p_product) THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-calculated-drafts');
  END IF;
  BEGIN
    DELETE FROM public.payload_locked_documents d WHERE d.id IN (
      SELECT r.parent_id FROM public.payload_locked_documents_rels r WHERE r.path = 'document' AND r.jewelry_products_id = p_product);
    DELETE FROM public._jewelry_products_v v WHERE v.parent_id = p_product;
    DELETE FROM public.jewelry_products m WHERE m.id = p_product RETURNING m.scene_id INTO v_scene;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 1 THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
  EXCEPTION WHEN check_violation OR unique_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    v_reason := public.djs_editor_lifecycle_database_refusal(v_state, v_constraint);
    IF v_reason IS NULL THEN
      RAISE;
    END IF;
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END;
  PERFORM public.djs_editor_lifecycle_scene_sync(v_scene, NULL);
  PERFORM public.djs_editor_complete(p_owner, p_operation, 'delete', p_product, v_fingerprint, v_begin.revision, NULL, true);
  RETURN QUERY SELECT false, true;
END
$fn$;

-- The read-only pass before a restore: authority, then 207209, then the restore's own checks up to its
-- photo rules, without any lock or write. Answers the stored file names of the photos new to the product that the
-- restore will check, in the rows' order, and stops where the restore will refuse (stop_after: refused after this
-- file). No rows for a replay, a reused key, a stale revision, a missing or changed version, or an earlier refusal:
-- the restore answers those. The writer checks those files (5 s for all of them) while this transaction holds 207209,
-- then calls the restore in the same transaction with the sha256 of each file name it found.
CREATE FUNCTION public.djs_product_restore_photo_files(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_version pg_catalog.int4, p_expected_latest pg_catalog.int4)
RETURNS TABLE(media_id pg_catalog.int4, media_filename pg_catalog.text, stop_after pg_catalog.bool)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_newest pg_catalog.int4; v_restored record; v_latest pg_catalog.int4; v_base record; v_store pg_catalog.text; v_photos record;
BEGIN
  IF p_operation IS NULL OR p_operation::pg_catalog.text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_product IS NULL OR p_product <= 0 OR p_version IS NULL OR p_version <= 0 OR p_expected_latest IS NULL OR p_expected_latest <= 0 THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- Outside the block below: a caught refusal must not release them.
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  -- V2-05 P1: a read under the grant of exactly this operation, product and revision (000 djs_grant_reads), never
  -- under one this transaction consumed for another product or operation.
  IF NOT public.djs_grant_reads(p_owner, p_session, p_operation, p_product, p_expected_revision, ARRAY['restore']) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  IF EXISTS (SELECT 1 FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation)
     OR public.djs_editor_revision(p_product) IS DISTINCT FROM p_expected_revision
     OR NOT EXISTS (SELECT 1 FROM public._jewelry_products_v v WHERE v.id = p_version AND v.parent_id = p_product) THEN
    RETURN;
  END IF;
  SELECT v.id INTO v_newest FROM public._jewelry_products_v v WHERE v.parent_id = p_product ORDER BY v.id DESC LIMIT 1;
  IF v_newest IS DISTINCT FROM p_expected_latest THEN
    RETURN;
  END IF;
  BEGIN
    -- djs_editor_lifecycle_restore's reads and rules before applyPhotoRules.
    SELECT * INTO v_restored FROM public.djs_editor_lifecycle_row(p_product, p_version);
    IF NOT FOUND OR v_restored.finite IS DISTINCT FROM true
       OR NOT EXISTS (SELECT 1 FROM public._jewelry_products_v_locales l WHERE l._parent_id = p_version AND l._locale = 'fr') THEN
      RETURN;
    END IF;
    v_latest := public.djs_editor_lifecycle_latest(p_product);
    SELECT * INTO v_base FROM public.djs_editor_lifecycle_row(p_product, v_latest);
    SELECT c.currency::pg_catalog.text INTO v_store FROM public.store_currency c WHERE c.id = 1;
    IF v_base.finite IS DISTINCT FROM true OR v_store IS NULL
       OR (coalesce(v_base.stable_id, '') <> '' AND coalesce(v_restored.stable_id, '') <> '' AND v_restored.stable_id <> v_base.stable_id)
       OR public.djs_editor_lifecycle_currency_rules(coalesce(v_restored.slug, v_base.slug), v_restored.currency, v_base.price_minor, v_base.custom_price_minor,
         v_base.currency, v_store) IS NOT NULL THEN
      RETURN;
    END IF;
    SELECT * INTO v_photos FROM public.djs_editor_lifecycle_restore_photos(p_product, p_version, v_latest, 'files', NULL, NULL);
  EXCEPTION WHEN SQLSTATE 'DJ001' OR SQLSTATE 'DJ003' OR SQLSTATE 'DJ004' OR SQLSTATE 'DJ005' OR SQLSTATE 'DJ006' OR SQLSTATE 'DJ007' THEN
    RETURN;
  END;
  RETURN QUERY SELECT t.m, t.f, t.l FROM ROWS FROM (pg_catalog.unnest(v_photos.o_files_media), pg_catalog.unnest(v_photos.o_files_names), pg_catalog.unnest(v_photos.o_files_last))
    WITH ORDINALITY AS t(m, f, l, n) ORDER BY t.n;
END
$fn$;

-- POST /manager/api/products/:id/restore: restoreProductVersionChecked under 207209 (the product exists: begin; the
-- version is this product's; the newest version by id is the one the history showed), then the restore.
-- p_confirmed: the activation the writer's evaluator confirmed (djs_product_calculated_state with the version), or
-- NULL. p_checked_media / p_checked_files: the photos whose stored file the writer found in this transaction, with the
-- sha256 (hex) of each file name djs_product_restore_photo_files answered.
CREATE FUNCTION public.djs_product_restore_version(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_version pg_catalog.int4, p_expected_latest pg_catalog.int4, p_confirmed pg_catalog.int4,
  p_checked_media pg_catalog.int4[], p_checked_files pg_catalog.text[])
RETURNS TABLE(replayed pg_catalog.bool, revision pg_catalog.text, updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_fingerprint pg_catalog.text; v_begin record; v_done record; v_written pg_catalog.timestamptz; v_newest pg_catalog.int4;
BEGIN
  IF p_version IS NULL OR p_version <= 0 OR p_expected_latest IS NULL OR p_expected_latest <= 0
     OR (p_checked_media IS NULL) <> (p_checked_files IS NULL)
     OR (p_checked_media IS NOT NULL AND (pg_catalog.array_ndims(p_checked_media) > 1 OR pg_catalog.cardinality(p_checked_media) <> pg_catalog.cardinality(p_checked_files)
       OR pg_catalog.array_position(p_checked_media, NULL) IS NOT NULL
       OR EXISTS (SELECT 1 FROM pg_catalog.unnest(p_checked_files) f WHERE f IS NULL OR f !~ '^[0-9a-f]{64}$'))) THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  v_fingerprint := public.djs_editor_fingerprint('restore', p_product, p_expected_revision,
    pg_catalog.jsonb_build_object('versionId', p_version, 'expectedLatestId', p_expected_latest));
  SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'restore', p_product, p_expected_revision, v_fingerprint);
  IF v_begin.replay THEN
    IF v_begin.revision IS NULL OR v_begin.result_updated_at IS NULL OR v_begin.product_deleted IS DISTINCT FROM false THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    RETURN QUERY SELECT true, v_begin.revision, v_begin.result_updated_at;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public._jewelry_products_v v WHERE v.id = p_version AND v.parent_id = p_product) THEN
    PERFORM public.djs_editor_refuse('DJ005', 'product-version-missing');
  END IF;
  -- findVersions({ parent, sort: '-id', limit: 1 }).
  SELECT v.id INTO v_newest FROM public._jewelry_products_v v WHERE v.parent_id = p_product ORDER BY v.id DESC LIMIT 1;
  IF v_newest IS DISTINCT FROM p_expected_latest THEN
    PERFORM public.djs_editor_refuse('DJ006', 'product-changed');
  END IF;
  v_written := public.djs_editor_lifecycle_restore(p_product, p_version, p_confirmed, p_checked_media, p_checked_files);
  SELECT * INTO v_done FROM public.djs_editor_complete(p_owner, p_operation, 'restore', p_product, v_fingerprint, v_begin.revision, v_written, false);
  RETURN QUERY SELECT false, v_done.revision, v_done.result_updated_at;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Ownership and privileges.

-- The helpers: every one executable by djs_product_editor only.
REVOKE ALL ON FUNCTION public.djs_editor_lifecycle_trim(text), public.djs_editor_lifecycle_length(text), public.djs_editor_lifecycle_amount(numeric),
  public.djs_editor_lifecycle_tick(timestamptz), public.djs_editor_lifecycle_object_id(), public.djs_editor_lifecycle_floor(integer),
  public.djs_editor_lifecycle_latest(integer), public.djs_editor_lifecycle_row(integer, integer), public.djs_editor_lifecycle_photos(integer, integer),
  public.djs_editor_lifecycle_referenced(integer, integer), public.djs_editor_lifecycle_draft_texts(integer, text),
  public.djs_editor_lifecycle_calculated_rows(integer), public.djs_editor_lifecycle_product_facts(integer),
  public.djs_editor_lifecycle_binding(integer, integer, integer, integer, jsonb, integer), public.djs_editor_lifecycle_calculated(integer, integer, numeric),
  public.djs_editor_lifecycle_currency_rules(text, text, numeric, numeric, text, text), public.djs_editor_lifecycle_price_rules(text, numeric, text, numeric),
  public.djs_editor_lifecycle_active_price(text, numeric, numeric, text, numeric, integer),
  public.djs_editor_lifecycle_publication_rules(integer, text, integer, integer, text, numeric, numeric, text, numeric, integer, text, text, integer[], text[], text[], integer),
  public.djs_editor_lifecycle_validation(integer, integer, text, text, text, text, numeric, numeric),
  public.djs_editor_lifecycle_restore_photos(integer, integer, integer, text, integer[], text[]), public.djs_editor_lifecycle_database_refusal(text, text),
  public.djs_editor_lifecycle_scene_sync(integer, timestamptz), public.djs_editor_lifecycle_publication(integer, text, integer, integer),
  public.djs_editor_lifecycle_restore(integer, integer, integer, integer[], text[]),
  public.djs_product_calculated_state(integer, text, uuid, integer, text, integer),
  public.djs_product_publish(integer, text, uuid, integer, text, integer), public.djs_product_hide(integer, text, uuid, integer, text),
  public.djs_product_delete_draft(integer, text, uuid, integer, text),
  public.djs_product_restore_photo_files(integer, text, uuid, integer, text, integer, integer),
  public.djs_product_restore_version(integer, text, uuid, integer, text, integer, integer, integer, integer[], text[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.djs_editor_lifecycle_trim(text), public.djs_editor_lifecycle_length(text), public.djs_editor_lifecycle_amount(numeric),
  public.djs_editor_lifecycle_tick(timestamptz), public.djs_editor_lifecycle_object_id(), public.djs_editor_lifecycle_floor(integer),
  public.djs_editor_lifecycle_latest(integer), public.djs_editor_lifecycle_row(integer, integer), public.djs_editor_lifecycle_photos(integer, integer),
  public.djs_editor_lifecycle_referenced(integer, integer), public.djs_editor_lifecycle_draft_texts(integer, text),
  public.djs_editor_lifecycle_calculated_rows(integer), public.djs_editor_lifecycle_product_facts(integer),
  public.djs_editor_lifecycle_binding(integer, integer, integer, integer, jsonb, integer), public.djs_editor_lifecycle_calculated(integer, integer, numeric),
  public.djs_editor_lifecycle_currency_rules(text, text, numeric, numeric, text, text), public.djs_editor_lifecycle_price_rules(text, numeric, text, numeric),
  public.djs_editor_lifecycle_active_price(text, numeric, numeric, text, numeric, integer),
  public.djs_editor_lifecycle_publication_rules(integer, text, integer, integer, text, numeric, numeric, text, numeric, integer, text, text, integer[], text[], text[], integer),
  public.djs_editor_lifecycle_validation(integer, integer, text, text, text, text, numeric, numeric),
  public.djs_editor_lifecycle_restore_photos(integer, integer, integer, text, integer[], text[]), public.djs_editor_lifecycle_database_refusal(text, text),
  public.djs_editor_lifecycle_scene_sync(integer, timestamptz), public.djs_editor_lifecycle_publication(integer, text, integer, integer),
  public.djs_editor_lifecycle_restore(integer, integer, integer, integer[], text[])
  TO djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_calculated_state(integer, text, uuid, integer, text, integer) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_publish(integer, text, uuid, integer, text, integer) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_hide(integer, text, uuid, integer, text) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_delete_draft(integer, text, uuid, integer, text) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_restore_photo_files(integer, text, uuid, integer, text, integer, integer) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_restore_version(integer, text, uuid, integer, text, integer, integer, integer, integer[], text[]) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT EXECUTE ON FUNCTION public.djs_product_calculated_state(integer, text, uuid, integer, text, integer),
  public.djs_product_publish(integer, text, uuid, integer, text, integer), public.djs_product_hide(integer, text, uuid, integer, text),
  public.djs_product_delete_draft(integer, text, uuid, integer, text),
  public.djs_product_restore_photo_files(integer, text, uuid, integer, text, integer, integer),
  public.djs_product_restore_version(integer, text, uuid, integer, text, integer, integer, integer, integer[], text[])
  TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (5, '05-010-lifecycle.sql');
COMMIT;
