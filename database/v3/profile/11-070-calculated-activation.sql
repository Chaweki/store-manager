-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The owner's calculated-price activation as a writer definer function owned
-- by djs_product_editor. As for the other product writes and authentication,
-- the write is a SECURITY DEFINER function and Payload's path for it is
-- retired; product and activation writes go through the writer.
--
-- V2 applied this file as its SUPERUSER administrator, after
-- 001-product-editor.sql, 010-lifecycle.sql and 020-draft-move.sql, on a
-- marked disposable test database or on a database the operator confirmed by
-- name; here the install guard below confirms the target. Never on a shared
-- or developer database.
--
-- Ported from src/cms/calculated-price-activations.ts runActivation and the
-- Products hook it wrote through (Payload's draft update of the three
-- calculated fields, marked with ACTIVATION_CONTEXT, now retired). The same
-- checks run in the same order, under the same locks, and the same rows are
-- written: the immutable activation record, then one draft version of the
-- product naming it (never published here).
--
-- Callable functions (owner djs_product_editor, SECURITY DEFINER, EXECUTE for
-- djs_v205_writer only):
-- - djs_product_activation_state: read-only. Authority, then 207209, then runActivation's steps 1-3 (below) with their
--   locks and no write; answers the screen's evaluator's input as JSON, or NULL when the activation will refuse before
--   the evaluator (or replay, or meet a reused key or a stale revision). The writer runs the evaluator (step 4: the
--   retired calculated-pricing engine (v1) and the digest reproduced, calculated-price-readiness.ts, which the database
--   cannot run), the amount, statement and selling-facts checks, and builds the activation statement and its sha256, in
--   the same transaction; then
-- - djs_product_activate_calculated_price: begin (revision and receipt, kind
--   'calculated-activation') first; steps 1-3 again (the locks are held; the
--   session's freshness is read again, which can only refuse); the amount, the
--   amount range and the replaced selling facts again; the activation record
--   with the writer's statement digest (the activation guard djs_calc_activation_guard
--   checks every binding again); the draft version (the hook's rules, the
--   product's edit locks, its scene); complete. A replay answers the stored
--   outcome: the activation the version written by the original request names.
-- Steps (runActivation):
--   1. the product row FOR SHARE, the store currency FOR SHARE, the approval as
--      the owner saw it (id, draft, revisions, digest, quote), then its quote,
--      draft, reviews and live approval locked FOR SHARE in every calculated-
--      price writer's order (010-lifecycle.sql djs_editor_lifecycle_binding);
--   2. the latest version is the one the owner saw (findByID draft: true, its
--      updatedAt, at millisecond precision);
--   3. the session is one of the owner's, signed in at most five minutes ago
--      (the authentication freshness rule; the database clock, where Payload
--      read the server's), not expired,
--      and never used to activate or to approve.
-- Differences from the TypeScript reference:
-- - the freshness clock is the database's (clock_timestamp(), milliseconds);
-- - the evaluator's verdict, the statement version in force and the statement
--   text are the writer's: the definer binds the record to the digest it is
--   given (as 020's file check binds a confirmation to a file name); the
--   activation guard checks every binding the database can;
-- - a missing product is begin's DJ005 (404), checked first;
-- - a lock wait past the 5 s cap is 55P03 (503 'busy'), where Payload failed
--   the request (the route's unconfirmed 500).
--
-- Answers (DJ006 reasons, the activation statuses of the route): activation-
-- approval-changed, -stale-draft, -quote-changed, -reviews-changed,
-- -acknowledgement-changed, -product-changed, -selling-price-changed,
-- -reauthentication-required, -invalid (an amount other than the approval's
-- gross), -amount (not_activatable: the gross cannot be activated),
-- -store-currency (not_activatable: the guard's USD rule), -product-rule
-- (not_activatable: a rule of the Products hook refused the draft version).
-- Any other error of the version write is not a refusal (Payload's route
-- answered it as an unconfirmed failure): it propagates.
--
-- Grants to djs_product_editor added here (010 grants the calculated-price
-- reads and their row locks):
-- | table                         | SELECT                                         | INSERT                                    |
-- |-------------------------------|------------------------------------------------|-------------------------------------------|
-- | users_sessions                | created_at (001: id, _parent_id, expires_at)   | —                                         |
-- | calculated_price_activations  | id, product_id, approval_id, amount_minor, auth_session_ref | product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest, auth_session_ref, auth_signed_in_at, activated_by_id |
-- | calculated_price_approvals    | auth_session_ref                               | —                                         |
-- Sequence: calculated_price_activations_id_seq (USAGE). The activation table's
-- own guard sets created_at and updated_at and refuses every UPDATE, DELETE and
-- TRUNCATE. Triggers checked: djs_calc_activation_guard (row, invoker: reads the
-- product, store currency, approval, quote, draft, reviews FOR SHARE, the user
-- and its sessions, all granted), djs_calc_activation_truncate (statement); the
-- version write meets the triggers listed in 020-draft-move.sql.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 11 of the profile).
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
    RAISE EXCEPTION 'V3 install: 11-070-calculated-activation.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql' THEN
    RAISE EXCEPTION 'V3 install: 11-070-calculated-activation.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

GRANT SELECT (created_at) ON public.users_sessions TO djs_product_editor;
GRANT SELECT (auth_session_ref) ON public.calculated_price_approvals TO djs_product_editor;
GRANT SELECT (id, product_id, approval_id, amount_minor, auth_session_ref),
  INSERT (product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest, auth_session_ref, auth_signed_in_at, activated_by_id)
  ON public.calculated_price_activations TO djs_product_editor;
GRANT USAGE ON SEQUENCE public.calculated_price_activations_id_seq TO djs_product_editor;

-- ---------------------------------------------------------------------------
-- Helpers (invoker rights).

-- runActivation steps 1-3, under 207209 (the caller holds it). o_reason: the first refusal (a DJ006 reason), or NULL;
-- then o_signed_in and o_ref (the session's created_at and the sha256 of its id), the approval's amounts and the
-- quote's karat. The rows stay locked until the transaction ends.
CREATE FUNCTION public.djs_editor_ca_checks(p_owner pg_catalog.int4, p_session pg_catalog.text, p_product pg_catalog.int4, p_approval pg_catalog.int4,
  p_draft pg_catalog.int4, p_draft_revision pg_catalog.int4, p_digest pg_catalog.text, p_quote pg_catalog.int4, p_quote_revision pg_catalog.int4,
  p_latest pg_catalog.text, OUT o_reason pg_catalog.text, OUT o_signed_in pg_catalog.timestamptz, OUT o_ref pg_catalog.text, OUT o_gross pg_catalog.text,
  OUT o_net pg_catalog.text, OUT o_tax pg_catalog.text, OUT o_karat pg_catalog.text)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_approval record; v_binding pg_catalog.text; v_latest pg_catalog.timestamptz; v_session record; v_now pg_catalog.timestamptz;
BEGIN
  -- 1. The locks, in order: the product, the store currency, then the approval's bindings.
  PERFORM 1 FROM public.jewelry_products m WHERE m.id = p_product FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ005', 'mutation-product-not-found');
  END IF;
  PERFORM 1 FROM public.store_currency c WHERE c.id = 1 FOR SHARE;
  SELECT p.product_id, p.draft_id, p.draft_revision, p.calculation_digest, p.gold_quote_id, p.quote_revision, p.gross_minor, p.net_minor, p.tax_minor,
    p.overlap_review_ids, p.basis_acknowledgement_id INTO v_approval FROM public.calculated_price_approvals p WHERE p.id = p_approval;
  IF NOT FOUND OR v_approval.product_id IS DISTINCT FROM p_product OR v_approval.draft_id IS DISTINCT FROM p_draft
     OR v_approval.draft_revision IS DISTINCT FROM p_draft_revision::pg_catalog.numeric OR v_approval.calculation_digest IS DISTINCT FROM p_digest
     OR v_approval.gold_quote_id IS DISTINCT FROM p_quote OR v_approval.quote_revision IS DISTINCT FROM p_quote_revision::pg_catalog.numeric THEN
    o_reason := 'activation-approval-changed';
    RETURN;
  END IF;
  v_binding := public.djs_editor_lifecycle_binding(p_product, p_approval, v_approval.draft_id, v_approval.gold_quote_id, v_approval.overlap_review_ids,
    v_approval.basis_acknowledgement_id);
  IF v_binding IS DISTINCT FROM 'ok' THEN
    o_reason := 'activation-' || pg_catalog.replace(coalesce(v_binding, 'approval_changed'), '_', '-');
    RETURN;
  END IF;
  -- 2. The version the owner saw: findByID({ draft: true })'s updatedAt (020-draft-move.sql's reading of it).
  WITH main AS (SELECT m.id, m.updated_at FROM public.jewelry_products m WHERE m.id = p_product),
  chosen AS (SELECT c.id FROM public._jewelry_products_v c JOIN main ON c.parent_id = main.id
    WHERE c.version__status = 'draft' AND (c.updated_at > main.updated_at OR c.latest = true)
    ORDER BY c.updated_at DESC, c.created_at DESC, c.id DESC LIMIT 1)
  SELECT d.updated_at INTO v_latest FROM (
    SELECT v.version_updated_at AS updated_at FROM chosen JOIN public._jewelry_products_v v ON v.id = chosen.id
    UNION ALL
    SELECT p.updated_at FROM public.jewelry_products p WHERE p.id = p_product AND NOT EXISTS (SELECT 1 FROM chosen)) d;
  IF v_latest IS NULL OR v_latest IS DISTINCT FROM p_latest::pg_catalog.timestamptz THEN
    o_reason := 'activation-product-changed';
    RETURN;
  END IF;
  -- 3. The session: one of the owner's, fresh (P5-1: signed in at most five minutes ago, not in the future, not expired),
  --    never used to activate or to approve.
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  SELECT s.created_at, s.expires_at INTO v_session FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session;
  IF NOT FOUND OR v_session.created_at IS NULL OR v_session.expires_at IS NULL OR NOT pg_catalog.isfinite(v_session.created_at)
     OR NOT pg_catalog.isfinite(v_session.expires_at) OR v_session.created_at > v_now OR v_now - v_session.created_at > interval '5 minutes'
     OR v_session.expires_at <= v_now THEN
    o_reason := 'activation-reauthentication-required';
    RETURN;
  END IF;
  o_ref := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_session, 'UTF8')), 'hex');
  IF EXISTS (SELECT 1 FROM public.calculated_price_activations a WHERE a.auth_session_ref = o_ref)
     OR EXISTS (SELECT 1 FROM public.calculated_price_approvals p WHERE p.auth_session_ref = o_ref) THEN
    o_reason := 'activation-reauthentication-required';
    RETURN;
  END IF;
  o_signed_in := v_session.created_at;
  o_gross := v_approval.gross_minor; o_net := v_approval.net_minor; o_tax := v_approval.tax_minor;
  SELECT q.karat::pg_catalog.text INTO o_karat FROM public.gold_quotes q WHERE q.id = v_approval.gold_quote_id;
END
$fn$;

-- The activation's payload.update({ locale: 'fr', draft: true, data: { pricingMethod: 'calculated', calculatedPriceMinor,
-- calculatedActivation } }) (Payload's saveVersion): the version merged from the base (p_base_version, or the main row
-- when NULL) with the three calculated fields, every locale row and image row of the base (renumbered, row ids kept),
-- `latest` cleared on older versions; 020-draft-move.sql djs_editor_dm_version's move branch, with those three fields.
-- Returns the version id.
CREATE FUNCTION public.djs_editor_ca_version(p_product pg_catalog.int4, p_base_version pg_catalog.int4, p_stable pg_catalog.text, p_store pg_catalog.text,
  p_stamp pg_catalog.timestamptz, p_amount pg_catalog.numeric, p_activation pg_catalog.int4) RETURNS pg_catalog.int4
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_id pg_catalog.int4;
BEGIN
  IF p_base_version IS NULL THEN
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at,
      snapshot, published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT p_product, p_stable, m.slug, m.collection_id, m.scene_id, m.scene_order, m.primary_media_id, m.price_minor,
      p_store::public.enum__jewelry_products_v_version_currency, p_stamp, m.created_at, 'draft', p_stamp, p_stamp, NULL, NULL, true,
      'calculated'::public.enum__jewelry_products_v_version_pricing_method, m.custom_price_minor, m.custom_price_reason, p_amount, p_activation
    FROM public.jewelry_products m WHERE m.id = p_product
    RETURNING n.id INTO v_id;
  ELSE
    INSERT INTO public._jewelry_products_v AS n (parent_id, version_stable_id, version_slug, version_collection_id, version_scene_id, version_scene_order,
      version_primary_media_id, version_price_minor, version_currency, version_updated_at, version_created_at, version__status, created_at, updated_at,
      snapshot, published_locale, latest, version_pricing_method, version_custom_price_minor, version_custom_price_reason, version_calculated_price_minor,
      version_calculated_activation_id)
    SELECT p_product, p_stable, b.version_slug, b.version_collection_id, b.version_scene_id, b.version_scene_order, b.version_primary_media_id,
      b.version_price_minor, p_store::public.enum__jewelry_products_v_version_currency, p_stamp, b.version_created_at, 'draft', p_stamp, p_stamp, NULL, NULL, true,
      'calculated'::public.enum__jewelry_products_v_version_pricing_method, b.version_custom_price_minor, b.version_custom_price_reason, p_amount, p_activation
    FROM public._jewelry_products_v b WHERE b.id = p_base_version AND b.parent_id = p_product
    RETURNING n.id INTO v_id;
  END IF;
  IF v_id IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  IF p_base_version IS NULL THEN
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.name, l.description, l._locale, v_id FROM public.jewelry_products_locales l WHERE l._parent_id = p_product ORDER BY l.id;
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_id, i.media_id, i.alt_fr, i.alt_ar, i.id
    FROM public.jewelry_products_images i WHERE i._parent_id = p_product;
  ELSE
    INSERT INTO public._jewelry_products_v_locales (version_name, version_description, _locale, _parent_id)
    SELECT l.version_name, l.version_description, l._locale, v_id FROM public._jewelry_products_v_locales l WHERE l._parent_id = p_base_version ORDER BY l.id;
    INSERT INTO public._jewelry_products_v_version_images (_order, _parent_id, media_id, alt_fr, alt_ar, _uuid)
    SELECT pg_catalog.row_number() OVER (ORDER BY i._order, i.id), v_id, i.media_id, i.alt_fr, i.alt_ar, COALESCE(NULLIF(i._uuid, ''), i.id::pg_catalog.text)
    FROM public._jewelry_products_v_version_images i WHERE i._parent_id = p_base_version;
  END IF;
  UPDATE public._jewelry_products_v o SET latest = false
  WHERE o.parent_id = p_product AND o.id <> v_id AND o.updated_at < p_stamp AND o.latest IS DISTINCT FROM false;
  RETURN v_id;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Callable functions.

-- The read-only pass before the activation: authority, 207209, then steps 1-3 with their locks. Answers the evaluator's
-- input when the activation reaches it, else NULL (the activation, in the same transaction, answers).
CREATE FUNCTION public.djs_product_activation_state(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_product pg_catalog.int4,
  p_expected_revision pg_catalog.text, p_approval pg_catalog.int4, p_draft pg_catalog.int4, p_draft_revision pg_catalog.int4, p_digest pg_catalog.text,
  p_quote pg_catalog.int4, p_quote_revision pg_catalog.int4, p_latest pg_catalog.text) RETURNS pg_catalog.jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE v_checks record; v_store pg_catalog.text;
BEGIN
  IF NOT public.djs_editor_dm_v4(p_operation) OR p_product IS NULL OR p_product <= 0 OR p_approval IS NULL OR p_approval <= 0 OR p_draft IS NULL OR p_draft <= 0
     OR p_draft_revision IS NULL OR p_draft_revision <= 0 OR p_quote IS NULL OR p_quote <= 0 OR p_quote_revision IS NULL OR p_quote_revision <= 0
     OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_latest IS NULL OR p_latest !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$' THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- Outside the block below: a caught refusal must not release them.
  PERFORM public.djs_editor_prepare();
  PERFORM public.djs_editor_authorize(p_owner, p_session);
  -- V2-05 P1: a read under the grant of exactly this operation, product and revision (000 djs_grant_reads), never
  -- under one this transaction consumed for another product or operation.
  IF NOT public.djs_grant_reads(p_owner, p_session, p_operation, p_product, p_expected_revision, ARRAY['calculated-activation']) THEN
    PERFORM public.djs_editor_refuse('DJ002', 'mutation-authority-refused');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  IF EXISTS (SELECT 1 FROM public.djs_product_operation_receipts r WHERE r.owner_id = p_owner AND r.operation_id = p_operation)
     OR public.djs_editor_revision(p_product) IS DISTINCT FROM p_expected_revision THEN
    RETURN NULL;
  END IF;
  BEGIN
    SELECT * INTO v_checks FROM public.djs_editor_ca_checks(p_owner, p_session, p_product, p_approval, p_draft, p_draft_revision, p_digest, p_quote,
      p_quote_revision, p_latest);
    IF v_checks.o_reason IS NOT NULL THEN
      RETURN NULL;
    END IF;
    SELECT c.currency::pg_catalog.text INTO v_store FROM public.store_currency c WHERE c.id = 1;
    RETURN pg_catalog.jsonb_build_object('productId', p_product, 'approvalId', p_approval, 'product', public.djs_editor_lifecycle_product_facts(p_product),
      'storeCurrency', v_store, 'approval', pg_catalog.jsonb_build_object('gross_minor', v_checks.o_gross, 'net_minor', v_checks.o_net, 'tax_minor', v_checks.o_tax),
      'karat', v_checks.o_karat, 'rows', public.djs_editor_lifecycle_calculated_rows(p_product));
  EXCEPTION WHEN SQLSTATE 'DJ001' OR SQLSTATE 'DJ003' OR SQLSTATE 'DJ004' OR SQLSTATE 'DJ005' OR SQLSTATE 'DJ006' OR SQLSTATE 'DJ007' THEN
    RETURN NULL;
  END;
END
$fn$;

-- POST /manager/api/products/:id/calculated-price-draft/activation: the activation. p_amount: the request's canonical
-- amount; p_replaced_*: the selling facts the owner saw; p_latest: the latest version's updatedAt the owner saw (UTC ISO,
-- milliseconds); p_statement_version and p_statement_digest: the statement the writer built and its sha256 (the digest
-- is derived from the request and the locked rows, so it is not part of the fingerprint; NULL when the state pass
-- answered nothing, and then refused if the activation ever reaches its record).
CREATE FUNCTION public.djs_product_activate_calculated_price(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid,
  p_product pg_catalog.int4, p_expected_revision pg_catalog.text, p_approval pg_catalog.int4, p_draft pg_catalog.int4, p_draft_revision pg_catalog.int4,
  p_digest pg_catalog.text, p_quote pg_catalog.int4, p_quote_revision pg_catalog.int4, p_amount pg_catalog.text, p_replaced_status pg_catalog.text,
  p_replaced_method pg_catalog.text, p_replaced_price pg_catalog.numeric, p_replaced_custom pg_catalog.numeric, p_replaced_calculated pg_catalog.numeric,
  p_replaced_currency pg_catalog.text, p_latest pg_catalog.text, p_statement_version pg_catalog.text, p_statement_digest pg_catalog.text)
RETURNS TABLE(replayed pg_catalog.bool, activation_id pg_catalog.int4, revision pg_catalog.text, updated_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_request pg_catalog.jsonb; v_fp pg_catalog.text; v_begin record; v_done record; v_checks record; v_facts record; v_activation pg_catalog.int4;
  v_state pg_catalog.text; v_constraint pg_catalog.text; v_reason pg_catalog.text; v_newest record; v_base record; v_store pg_catalog.text;
  v_clock pg_catalog.timestamptz := '-infinity'; v_stamp pg_catalog.timestamptz; v_stable pg_catalog.text; v_version pg_catalog.int4; v_found pg_catalog.int4;
BEGIN
  -- The writer's strict parse already refused these; checked again, before anything else.
  IF NOT public.djs_editor_dm_v4(p_operation) OR p_product IS NULL OR p_product <= 0 OR p_approval IS NULL OR p_approval <= 0 OR p_draft IS NULL OR p_draft <= 0
     OR p_draft_revision IS NULL OR p_draft_revision <= 0 OR p_quote IS NULL OR p_quote <= 0 OR p_quote_revision IS NULL OR p_quote_revision <= 0
     OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_amount IS NULL OR p_amount !~ '^[1-9][0-9]{0,15}$' OR p_amount::pg_catalog.numeric > 9007199254740991
     OR (p_replaced_status IS NOT NULL AND p_replaced_status NOT IN ('draft', 'published'))
     OR (p_replaced_method IS NOT NULL AND p_replaced_method NOT IN ('fixed', 'custom', 'calculated'))
     OR (p_replaced_currency IS NOT NULL AND p_replaced_currency NOT IN ('EUR', 'USD', 'AED', 'DZD'))
     OR (p_replaced_price IS NOT NULL AND p_replaced_price <> pg_catalog.trunc(p_replaced_price))
     OR (p_replaced_custom IS NOT NULL AND p_replaced_custom <> pg_catalog.trunc(p_replaced_custom))
     OR (p_replaced_calculated IS NOT NULL AND p_replaced_calculated <> pg_catalog.trunc(p_replaced_calculated))
     OR p_latest IS NULL OR p_latest !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     OR p_statement_version IS NULL OR p_statement_version !~ '^[a-z0-9][a-z0-9.-]{0,63}$'
     OR (p_statement_digest IS NOT NULL AND p_statement_digest !~ '^[0-9a-f]{64}$') THEN
    PERFORM public.djs_editor_refuse('DJ001', 'mutation-intent-invalid');
  END IF;
  -- The canonical request: every field the activation reads. A retry must be the same request.
  v_request := pg_catalog.jsonb_build_object(
    'approval', pg_catalog.jsonb_build_object('id', p_approval, 'draftId', p_draft, 'draftRevision', p_draft_revision, 'calculationDigest', p_digest,
      'quote', pg_catalog.jsonb_build_object('id', p_quote, 'revision', p_quote_revision)),
    'amount', pg_catalog.jsonb_build_object('basis', 'gross', 'minor', p_amount),
    'replaced', pg_catalog.jsonb_build_object('status', p_replaced_status, 'pricingMethod', p_replaced_method, 'priceMinor', p_replaced_price,
      'customPriceMinor', p_replaced_custom, 'calculatedPriceMinor', p_replaced_calculated, 'currency', p_replaced_currency),
    'latestVersion', pg_catalog.jsonb_build_object('updatedAt', p_latest), 'statementVersion', p_statement_version);
  v_fp := public.djs_editor_fingerprint('calculated-activation', p_product, p_expected_revision, v_request);
  -- T3/T5 first: authority, 207209, receipt, existence, revision.
  SELECT * INTO v_begin FROM public.djs_editor_begin(p_owner, p_session, p_operation, 'calculated-activation', p_product, p_expected_revision, v_fp);
  IF v_begin.replay THEN
    -- The stored outcome: the activation the version written by the original request names.
    SELECT a.id INTO v_found FROM public._jewelry_products_v v JOIN public.calculated_price_activations a ON a.id = v.version_calculated_activation_id
    WHERE v.parent_id = p_product AND v.updated_at = v_begin.result_updated_at AND a.product_id = p_product AND a.approval_id = p_approval
    ORDER BY v.id LIMIT 1;
    IF v_begin.revision IS NULL OR v_begin.result_updated_at IS NULL OR v_begin.product_deleted IS DISTINCT FROM false OR v_found IS NULL THEN
      PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
    END IF;
    RETURN QUERY SELECT true, v_found, v_begin.revision, v_begin.result_updated_at;
    RETURN;
  END IF;

  -- Steps 1-3, under the locks (the state pass took them already in this transaction).
  SELECT * INTO v_checks FROM public.djs_editor_ca_checks(p_owner, p_session, p_product, p_approval, p_draft, p_draft_revision, p_digest, p_quote,
    p_quote_revision, p_latest);
  IF v_checks.o_reason IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', v_checks.o_reason);
  END IF;
  -- Step 4's database part (the evaluator and the statement version in force ran in the writer): the amount is the
  -- approval's gross, which can be activated, and the replaced selling facts are the main row's.
  IF p_amount IS DISTINCT FROM v_checks.o_gross THEN
    PERFORM public.djs_editor_refuse('DJ006', 'activation-invalid');
  END IF;
  IF v_checks.o_gross !~ '^[0-9]+$' OR v_checks.o_gross::pg_catalog.numeric < 1 OR v_checks.o_gross::pg_catalog.numeric > 9007199254740991 THEN
    PERFORM public.djs_editor_refuse('DJ006', 'activation-amount');
  END IF;
  SELECT m._status::pg_catalog.text AS status, m.pricing_method::pg_catalog.text AS method, m.price_minor, m.custom_price_minor, m.calculated_price_minor,
    m.currency::pg_catalog.text AS currency INTO v_facts FROM public.jewelry_products m WHERE m.id = p_product;
  IF v_facts.status IS DISTINCT FROM p_replaced_status OR v_facts.method IS DISTINCT FROM p_replaced_method OR v_facts.price_minor IS DISTINCT FROM p_replaced_price
     OR v_facts.custom_price_minor IS DISTINCT FROM p_replaced_custom OR v_facts.calculated_price_minor IS DISTINCT FROM p_replaced_calculated
     OR v_facts.currency IS DISTINCT FROM p_replaced_currency THEN
    PERFORM public.djs_editor_refuse('DJ006', 'activation-selling-price-changed');
  END IF;

  -- Step 5: the record (the V2-09 guard checks every binding again), then the draft version that names it. The writer
  -- sends no statement digest when the state pass answered nothing: this point is then never reached (fail closed).
  IF p_statement_digest IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  BEGIN
    INSERT INTO public.calculated_price_activations AS a (product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest,
      auth_session_ref, auth_signed_in_at, activated_by_id)
    VALUES (p_product, p_approval, 'gross', p_amount::pg_catalog.numeric, 'USD', p_statement_version, p_statement_digest, v_checks.o_ref, v_checks.o_signed_in, p_owner)
    RETURNING a.id INTO v_activation;
  EXCEPTION WHEN unique_violation OR check_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    -- calculated-price-activations.ts REFUSALS: only the named guards are refusals.
    v_reason := CASE
      WHEN v_state = '23505' AND v_constraint = 'calculated_price_activations_one_per_session' THEN 'activation-reauthentication-required'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_approval' THEN 'activation-approval-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_currency' THEN 'activation-store-currency'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_draft' THEN 'activation-stale-draft'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_quote' THEN 'activation-quote-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_reviews' THEN 'activation-reviews-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_selling' THEN 'activation-selling-price-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_amount' THEN 'activation-invalid'
      WHEN v_state = '23514' AND v_constraint IN ('djs_calc_activation_activator', 'djs_calc_activation_session') THEN 'activation-reauthentication-required'
    END;
    IF v_reason IS NULL THEN
      RAISE;
    END IF;
    PERFORM public.djs_editor_refuse('DJ006', v_reason);
  END;

  -- The Products hook's draft update: checkDocumentLockStatus, a clock after every stamp the product holds, the merge
  -- base, the hook's rules (a refusal is the route's not_activatable 'product_rule'), the version, then afterChange: no
  -- photo is new, the scene is the base's, synchronized once.
  PERFORM public.djs_editor_dm_unlock_product(p_product);
  SELECT * INTO v_newest FROM public.djs_editor_dm_newest(p_product);
  IF v_newest.finite IS NOT TRUE THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  v_clock := GREATEST(v_clock, v_newest.newest);
  SELECT * INTO v_base FROM public.djs_editor_dm_base(p_product);
  IF NOT v_base.found_base OR v_base.finite IS NOT TRUE THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  SELECT sc.currency::pg_catalog.text INTO v_store FROM public.store_currency sc WHERE sc.id = 1;
  IF NOT FOUND THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  -- The hook's rules on the merged values. The calculated-field rule (I-3) passes: this is the marked activation of
  -- exactly this activation, with the calculated method, so the method rules are checked as for any valid method.
  IF public.djs_editor_dm_rule(v_base.slug, v_base.currency, 'fixed', v_base.custom, v_base.reason, v_base.price, v_base.price, v_base.custom, v_base.currency,
       v_base.method, v_store) IS NOT NULL THEN
    PERFORM public.djs_editor_refuse('DJ006', 'activation-product-rule');
  END IF;
  v_stable := CASE WHEN COALESCE(v_base.stable_id, '') = '' THEN 'DEMO-CMS-' || pg_catalog.gen_random_uuid()::pg_catalog.text ELSE v_base.stable_id END;
  v_clock := public.djs_editor_dm_tick(v_clock);
  v_stamp := v_clock;
  v_version := public.djs_editor_ca_version(p_product, v_base.version_id, v_stable, v_store, v_stamp, p_amount::pg_catalog.numeric, v_activation);
  IF v_base.scene IS NOT NULL THEN
    v_clock := public.djs_editor_dm_tick(v_clock);
    PERFORM public.djs_editor_dm_scene(v_base.scene, v_clock);
  END IF;

  -- T3/T5 after the last write: the version's timestamp is the outcome.
  SELECT * INTO v_done FROM public.djs_editor_complete(p_owner, p_operation, 'calculated-activation', p_product, v_fp, v_begin.revision, v_stamp, false);
  IF v_done.result_updated_at IS DISTINCT FROM v_stamp OR v_done.revision IS NULL OR v_version IS NULL THEN
    PERFORM public.djs_editor_refuse('DJ007', 'mutation-state-unreadable');
  END IF;
  RETURN QUERY SELECT false, v_activation, v_done.revision, v_done.result_updated_at;
END
$fn$;

-- ---------------------------------------------------------------------------
-- Ownership and EXECUTE.

REVOKE ALL ON FUNCTION
  public.djs_editor_ca_checks(integer, text, integer, integer, integer, integer, text, integer, integer, text),
  public.djs_editor_ca_version(integer, integer, text, text, timestamptz, numeric, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  public.djs_editor_ca_checks(integer, text, integer, integer, integer, integer, text, integer, integer, text),
  public.djs_editor_ca_version(integer, integer, text, text, timestamptz, numeric, integer)
  TO djs_product_editor;
REVOKE ALL ON FUNCTION
  public.djs_product_activation_state(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text),
  public.djs_product_activate_calculated_price(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text, text, text, numeric, numeric, numeric, text, text, text, text)
  FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_activation_state(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT CREATE ON SCHEMA public TO djs_product_editor;
ALTER FUNCTION public.djs_product_activate_calculated_price(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text, text, text, numeric, numeric, numeric, text, text, text, text) OWNER TO djs_product_editor;
REVOKE CREATE ON SCHEMA public FROM djs_product_editor;
GRANT EXECUTE ON FUNCTION
  public.djs_product_activation_state(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text),
  public.djs_product_activate_calculated_price(integer, text, uuid, integer, text, integer, integer, integer, text, integer, integer, text, text, text, numeric, numeric, numeric, text, text, text, text)
  TO djs_v3_manager;

INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (11, '11-070-calculated-activation.sql');
COMMIT;
