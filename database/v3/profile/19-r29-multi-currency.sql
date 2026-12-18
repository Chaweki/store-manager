-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- V3 profile · multi-currency gold pricing. Position 19 of the profile, appended: files 00 to 18 are unchanged.
-- PostgreSQL 16 and 17. Needs the migration 20261130_120000_r29_s3b_pricing_chain.
--
-- What this file adds:
-- - djs_runtime_pricing (in V3_PROFILE_ROLES only): a NOLOGIN owner with the pricing writers' grants: column SELECT,
--   INSERT and the one update each reference chain allows (UPDATE (deactivated_at, deactivated_by_id) on profiles),
--   USAGE on their sequences, the row locks of the pricing hold (UPDATE on one inert column of products, the store
--   currency and gold quotes: 040's pattern), and reading and applying this transaction's hold (the product definers'
--   grant on public.djs_v3_holds).
-- - The functions of V2's multi-currency file (080), byte for byte: the pricing hold, the four bound writers,
--   djs_grant_kind with the four pricing audiences, and the activation definer replaced. Their pins are V2's
--   (database/v3/inherited-function-pins.json), so the verifier compares them with the V2 source.
-- - djs_v3_authority_hold replaced: file 01's text, every line byte for byte, plus the shapes of the four bound pricing
--   kinds. Its V3 pin is the contract's.
-- - djs_product_editor reads the new columns and the reference data (the pricing guards it fires are invoker) and may
--   take the pricing hold; it inserts an activation's engine.
-- - djs_v3_manager executes the four writers and the hold; PUBLIC executes none. The storefront gets nothing.
--
-- What the holds prove is unchanged (L-1): a live, active owner session, not the owner's browser. L-1 also covers the
-- four pricing operations.
--
-- The installer replaces functions owned by djs_v3_authority and djs_product_editor, and hands the new ones to
-- djs_runtime_pricing, through SET and INHERIT memberships: djs_runtime_pricing's comes from createrole_self_grant (this
-- session creates it, install.ts releases it), the two others are granted here and revoked before the end, as file 16
-- does, so a fresh install and an upgrade end with the same ADMIN-only memberships.
BEGIN;
DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 19 of the profile).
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
    RAISE EXCEPTION 'V3 install: 19-r29-multi-currency.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql'
     AND installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql,13:13-096-store-settings.sql,14:14-storefront-confidentiality-supabase.sql,15:15-search-path-hardening.sql,16:16-draft-nonces.sql,17:17-media-storage-gate.sql,18:18-media-delete-gate.sql' THEN
    RAISE EXCEPTION 'V3 install: 19-r29-multi-currency.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = 'public.calculated_price_approvals'::pg_catalog.regclass
                 AND a.attname = 'pricing_engine' AND NOT a.attisdropped)
     OR pg_catalog.to_regclass('public.store_pricing_rule_revisions') IS NULL THEN
    RAISE EXCEPTION 'V3 install: 19-r29-multi-currency.sql needs the R29-S3a and R29-S3b migrations';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'djs_runtime_pricing')
     OR pg_catalog.to_regprocedure('public.djs_r29_pricing_hold(integer,boolean,integer,integer,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'V3 install: djs_runtime_pricing or the pricing hold already exists in this cluster or database';
  END IF;
END
$pre$;

-- CREATE OR REPLACE of a function needs its owner's privileges (INHERIT): memberships granted here, revoked below.
GRANT djs_v3_authority TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;
GRANT djs_product_editor TO CURRENT_USER WITH INHERIT TRUE, SET TRUE GRANTED BY CURRENT_USER;

CREATE ROLE djs_runtime_pricing NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_runtime_pricing;
-- The pricing hold's row locks (040's pattern): read the key, lock FOR SHARE / FOR KEY SHARE (UPDATE on one inert column
-- each; no function updates these rows). The store-rules writer also locks the store-currency row FOR UPDATE.
GRANT SELECT (id), UPDATE (updated_at) ON public.jewelry_products TO djs_runtime_pricing;
GRANT SELECT (id), UPDATE (updated_at) ON public.store_currency TO djs_runtime_pricing;
GRANT SELECT (id), UPDATE (updated_at) ON public.gold_quotes TO djs_runtime_pricing;
-- The reference data: read, insert, and the one update each chain allows; their guards (invoker) read
-- the profile FOR SHARE and the chain's earlier rows.
GRANT SELECT (id, kind, label, created_by_id, created_at, deactivated_at, deactivated_by_id), INSERT (kind, label, created_by_id),
  UPDATE (deactivated_at, deactivated_by_id) ON public.exchange_rate_profiles TO djs_runtime_pricing;
GRANT SELECT (id, profile_id, base_currency, quote_currency, rate, revision, supersedes_id, superseded_at, created_by_id, created_at),
  INSERT (profile_id, base_currency, quote_currency, rate, revision, supersedes_id, created_by_id), UPDATE (superseded_at) ON public.exchange_rates TO djs_runtime_pricing;
GRANT SELECT (id, revision, increments, supersedes_id, superseded_at, created_by_id, created_at), INSERT (revision, increments, supersedes_id, created_by_id),
  UPDATE (superseded_at) ON public.store_pricing_rule_revisions TO djs_runtime_pricing;
GRANT USAGE ON SEQUENCE public.exchange_rate_profiles_id_seq, public.exchange_rates_id_seq, public.store_pricing_rule_revisions_id_seq TO djs_runtime_pricing;
-- This transaction's hold, read and applied (the product definers' grant of 001, table renamed); never inserted.
GRANT SELECT (owner_id, session_id, operation_kind, operation_id, target_id, expected_revision, request_fingerprint, consumed_xact, applied_at, revoked_at),
  UPDATE (applied_at) ON public.djs_v3_holds TO djs_runtime_pricing;
GRANT EXECUTE ON FUNCTION public.djs_grant_applied(bigint, text, text, uuid, integer, text, text), public.djs_grant_fingerprint(text, integer, text, jsonb)
  TO djs_runtime_pricing;
-- The pricing guards (invoker) read the new columns and the reference data when djs_product_editor activates or
-- publishes a v2 price, and take the pricing hold; the replaced activation inserts the engine. Their v2 branch also
-- reads the draft's pricing_currency (the bindings it compares with the approval's), which file 05 never granted on
-- drafts: granted here.
GRANT SELECT (currency, amount_per_gram) ON public.gold_quotes TO djs_product_editor;
GRANT SELECT (pricing_currency, pricing_engine, gold_mode, quote_currency, quote_amount_per_gram, profile_id, profile_kind, profile_label, rate_entry_id,
  rate_entry_revision, rate_base, rate_quote, rate, store_rules_id, store_rules_revision, store_rules_increment) ON public.calculated_price_drafts TO djs_product_editor;
GRANT SELECT (pricing_engine, gold_mode, quote_currency, quote_amount_per_gram, profile_id, profile_kind, profile_label, rate_entry_id, rate_entry_revision,
  rate_base, rate_quote, rate, store_rules_id, store_rules_revision, store_rules_increment) ON public.calculated_price_approvals TO djs_product_editor;
GRANT INSERT (pricing_engine) ON public.calculated_price_activations TO djs_product_editor;
GRANT SELECT (id, kind, label, deactivated_at) ON public.exchange_rate_profiles TO djs_product_editor;
GRANT SELECT (id, profile_id, base_currency, quote_currency, rate, revision, superseded_at) ON public.exchange_rates TO djs_product_editor;
GRANT SELECT (id, revision, increments, superseded_at) ON public.store_pricing_rule_revisions TO djs_product_editor;

-- Copied verbatim from V2's multi-currency file (080).
CREATE OR REPLACE FUNCTION public.djs_grant_kind(p_audience pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT CASE p_audience
    WHEN 'product.saveDraft' THEN 'draft-save' WHEN 'product.publish' THEN 'publish' WHEN 'product.hide' THEN 'hide'
    WHEN 'product.deleteDraft' THEN 'delete' WHEN 'product.restoreVersion' THEN 'restore' WHEN 'product.moveToCollection' THEN 'collection-move'
    WHEN 'product.activateCalculatedPrice' THEN 'calculated-activation' WHEN 'product.operationReceipt' THEN 'operation-receipt'
    WHEN 'product.moveReceipt' THEN 'move-receipt' WHEN 'product.createDraft' THEN 'create' WHEN 'product.creationReceipt' THEN 'creation-receipt'
    WHEN 'pricing.createRateProfile' THEN 'rate-profile-create' WHEN 'pricing.deactivateRateProfile' THEN 'rate-profile-deactivate'
    WHEN 'pricing.setExchangeRate' THEN 'exchange-rate-set' WHEN 'pricing.setStoreRules' THEN 'store-rules-set'
  END
$fn$;

CREATE FUNCTION public.djs_r29_pricing_hold(p_product pg_catalog.int4, p_share pg_catalog.bool, p_quote pg_catalog.int4, p_profile pg_catalog.int4,
  p_rate pg_catalog.int4) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_product IS NULL OR p_product <= 0 OR p_share IS NULL OR p_quote IS NULL OR p_quote <= 0
     OR (p_profile IS NULL) <> (p_rate IS NULL) OR p_profile <= 0 OR p_rate <= 0 THEN
    RAISE EXCEPTION 'r29-pricing-hold-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  IF p_share THEN
    PERFORM 1 FROM public.jewelry_products AS p WHERE p.id = p_product FOR SHARE;
  ELSE
    PERFORM 1 FROM public.jewelry_products AS p WHERE p.id = p_product FOR KEY SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.store_currency AS s WHERE s.id = 1 FOR SHARE;
  PERFORM 1 FROM public.store_pricing_rule_revisions AS r WHERE r.superseded_at IS NULL FOR SHARE;
  PERFORM 1 FROM public.gold_quotes AS q WHERE q.id = p_quote FOR SHARE;
  IF p_profile IS NOT NULL THEN
    PERFORM 1 FROM public.exchange_rate_profiles AS f WHERE f.id = p_profile FOR SHARE;
    PERFORM 1 FROM public.exchange_rates AS e WHERE e.id = p_rate FOR SHARE;
  END IF;
  RETURN true;
END
$fn$;

CREATE FUNCTION public.djs_r29_profile_create(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_kind pg_catalog.text,
  p_label pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval; v_request pg_catalog.jsonb; v_id pg_catalog.int4;
  v_state pg_catalog.text; v_constraint pg_catalog.text;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$' OR p_operation IS NULL
     OR p_kind IS NULL OR p_kind NOT IN ('official', 'supplier', 'market', 'custom')
     OR p_label IS NULL OR p_label = '' OR p_label IS NOT NFC NORMALIZED
     OR pg_catalog.char_length(p_label) + pg_catalog.char_length(pg_catalog.regexp_replace(p_label, '[^\U00010000-\U0010ffff]', '', 'g')) > 256 THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  v_request := pg_catalog.jsonb_build_object('kind', p_kind, 'label', p_label);
  IF NOT public.djs_grant_applied(p_owner, p_session, 'rate-profile-create', p_operation, NULL, NULL,
       public.djs_grant_fingerprint('rate-profile-create', NULL, NULL, v_request)) THEN
    RAISE EXCEPTION 'r29-pricing-authority-refused' USING ERRCODE = 'DR002';
  END IF;
  BEGIN
    INSERT INTO public.exchange_rate_profiles AS f (kind, label, created_by_id)
    VALUES (p_kind::public.enum_exchange_rate_profiles_kind, p_label, p_owner) RETURNING f.id INTO v_id;
  EXCEPTION WHEN unique_violation OR check_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    IF v_state = '23505' THEN
      RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
    END IF;
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END;
  RETURN v_id;
END
$fn$;

CREATE FUNCTION public.djs_r29_profile_deactivate(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_profile pg_catalog.int4)
RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval; v_request pg_catalog.jsonb; v_id pg_catalog.int4;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$' OR p_operation IS NULL
     OR p_profile IS NULL OR p_profile <= 0 THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  v_request := pg_catalog.jsonb_build_object('profile', p_profile);
  IF NOT public.djs_grant_applied(p_owner, p_session, 'rate-profile-deactivate', p_operation, p_profile, NULL,
       public.djs_grant_fingerprint('rate-profile-deactivate', p_profile, NULL, v_request)) THEN
    RAISE EXCEPTION 'r29-pricing-authority-refused' USING ERRCODE = 'DR002';
  END IF;
  -- The expected head: the profile, active, locked FOR UPDATE (every pricing transaction bound to it holds it FOR SHARE).
  SELECT f.id INTO v_id FROM public.exchange_rate_profiles AS f WHERE f.id = p_profile AND f.deactivated_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
  END IF;
  UPDATE public.exchange_rate_profiles AS f SET deactivated_at = pg_catalog.clock_timestamp(), deactivated_by_id = p_owner WHERE f.id = v_id;
  RETURN v_id;
END
$fn$;

CREATE FUNCTION public.djs_r29_rate_set(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_profile pg_catalog.int4,
  p_base pg_catalog.text, p_quote pg_catalog.text, p_rate pg_catalog.text, p_expected_active pg_catalog.int4, p_expected_revision pg_catalog.int4)
RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval; v_request pg_catalog.jsonb; v_head record;
  v_id pg_catalog.int4; v_state pg_catalog.text; v_constraint pg_catalog.text;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$' OR p_operation IS NULL
     OR p_profile IS NULL OR p_profile <= 0
     OR p_base IS NULL OR p_base NOT IN ('EUR', 'USD', 'AED', 'DZD') OR p_quote IS NULL OR p_quote NOT IN ('EUR', 'USD', 'AED', 'DZD') OR p_base = p_quote
     OR p_rate IS NULL OR p_rate !~ '^(0|[1-9][0-9]{0,9})[.][0-9]{10}$'
     OR (p_expected_active IS NULL) <> (p_expected_revision IS NULL) OR p_expected_active <= 0 OR p_expected_revision <= 0 THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  IF p_rate::pg_catalog.numeric <= 0 OR p_rate::pg_catalog.numeric > 1000000000 THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  v_request := pg_catalog.jsonb_build_object('profile', p_profile, 'base', p_base, 'quote', p_quote, 'rate', p_rate,
    'expectedActive', p_expected_active, 'expectedRevision', p_expected_revision);
  IF NOT public.djs_grant_applied(p_owner, p_session, 'exchange-rate-set', p_operation, p_profile, NULL,
       public.djs_grant_fingerprint('exchange-rate-set', p_profile, NULL, v_request)) THEN
    RAISE EXCEPTION 'r29-pricing-authority-refused' USING ERRCODE = 'DR002';
  END IF;
  PERFORM 1 FROM public.exchange_rate_profiles AS f WHERE f.id = p_profile AND f.deactivated_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
  END IF;
  SELECT r.id, r.revision INTO v_head FROM public.exchange_rates AS r
   WHERE r.profile_id = p_profile AND r.base_currency = p_base::public.enum_store_currency_currency
     AND r.quote_currency = p_quote::public.enum_store_currency_currency AND r.superseded_at IS NULL FOR UPDATE;
  IF v_head.id IS DISTINCT FROM p_expected_active OR v_head.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
  END IF;
  BEGIN
    IF v_head.id IS NOT NULL THEN
      UPDATE public.exchange_rates AS r SET superseded_at = pg_catalog.clock_timestamp() WHERE r.id = v_head.id;
    END IF;
    INSERT INTO public.exchange_rates AS r (profile_id, base_currency, quote_currency, rate, revision, supersedes_id, created_by_id)
    VALUES (p_profile, p_base::public.enum_store_currency_currency, p_quote::public.enum_store_currency_currency, p_rate,
      COALESCE(p_expected_revision, 0) + 1, p_expected_active, p_owner) RETURNING r.id INTO v_id;
  EXCEPTION WHEN unique_violation OR check_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    IF v_state = '23505' OR v_constraint IN ('djs_exchange_rate_profile_active', 'djs_exchange_rate_guard') THEN
      RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
    END IF;
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END;
  RETURN v_id;
END
$fn$;

CREATE FUNCTION public.djs_r29_store_rules_set(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid, p_increments pg_catalog.jsonb,
  p_expected_active pg_catalog.int4, p_expected_revision pg_catalog.int4) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval; v_request pg_catalog.jsonb; v_head record;
  v_id pg_catalog.int4; v_state pg_catalog.text;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$' OR p_operation IS NULL
     OR p_increments IS NULL OR pg_catalog.jsonb_typeof(p_increments) <> 'object' OR p_increments - ARRAY['AED', 'DZD', 'EUR', 'USD'] <> '{}'::pg_catalog.jsonb
     OR (p_expected_active IS NULL) <> (p_expected_revision IS NULL) OR p_expected_active <= 0 OR p_expected_revision <= 0 THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_increments) AS e(k, v) WHERE pg_catalog.jsonb_typeof(e.v) <> 'number' OR e.v::pg_catalog.text !~ '^[1-9][0-9]{0,6}$') THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_increments) AS e(k, v) WHERE e.v::pg_catalog.text::pg_catalog.numeric > 1000000) THEN
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END IF;
  v_request := pg_catalog.jsonb_build_object('increments', p_increments, 'expectedActive', p_expected_active, 'expectedRevision', p_expected_revision);
  IF NOT public.djs_grant_applied(p_owner, p_session, 'store-rules-set', p_operation, NULL, NULL,
       public.djs_grant_fingerprint('store-rules-set', NULL, NULL, v_request)) THEN
    RAISE EXCEPTION 'r29-pricing-authority-refused' USING ERRCODE = 'DR002';
  END IF;
  PERFORM 1 FROM public.store_currency AS c WHERE c.id = 1 FOR UPDATE;
  SELECT s.id, s.revision INTO v_head FROM public.store_pricing_rule_revisions AS s WHERE s.superseded_at IS NULL FOR UPDATE;
  IF v_head.id IS DISTINCT FROM p_expected_active OR v_head.revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
  END IF;
  BEGIN
    IF v_head.id IS NOT NULL THEN
      UPDATE public.store_pricing_rule_revisions AS s SET superseded_at = pg_catalog.clock_timestamp() WHERE s.id = v_head.id;
    END IF;
    INSERT INTO public.store_pricing_rule_revisions AS s (revision, increments, supersedes_id, created_by_id)
    VALUES (COALESCE(p_expected_revision, 0) + 1, p_increments, p_expected_active, p_owner) RETURNING s.id INTO v_id;
  EXCEPTION WHEN unique_violation OR check_violation THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state = '23505' THEN
      RAISE EXCEPTION 'r29-pricing-conflict' USING ERRCODE = 'DR004';
    END IF;
    RAISE EXCEPTION 'r29-pricing-input-invalid' USING ERRCODE = 'DR001';
  END;
  RETURN v_id;
END
$fn$;

CREATE OR REPLACE FUNCTION public.djs_product_activate_calculated_price(p_owner pg_catalog.int4, p_session pg_catalog.text, p_operation pg_catalog.uuid,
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
  v_engine pg_catalog.text; v_pricing pg_catalog.text;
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
  -- R29-S3b: a v1 approval is activated in USD with no engine, exactly as before; a v2 approval in its pricing currency, with
  -- its engine. Both are the approval's (immutable); the activation guard checks them again.
  SELECT p.pricing_engine, p.pricing_currency INTO v_engine, v_pricing FROM public.calculated_price_approvals p WHERE p.id = p_approval;
  BEGIN
    IF v_engine IS NULL THEN
    INSERT INTO public.calculated_price_activations AS a (product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest,
      auth_session_ref, auth_signed_in_at, activated_by_id)
    VALUES (p_product, p_approval, 'gross', p_amount::pg_catalog.numeric, 'USD', p_statement_version, p_statement_digest, v_checks.o_ref, v_checks.o_signed_in, p_owner)
    RETURNING a.id INTO v_activation;
    ELSE
      INSERT INTO public.calculated_price_activations AS a (product_id, approval_id, amount_basis, amount_minor, pricing_currency, statement_version, statement_digest,
        auth_session_ref, auth_signed_in_at, activated_by_id, pricing_engine)
      VALUES (p_product, p_approval, 'gross', p_amount::pg_catalog.numeric, v_pricing, p_statement_version, p_statement_digest, v_checks.o_ref, v_checks.o_signed_in,
        p_owner, v_engine)
      RETURNING a.id INTO v_activation;
    END IF;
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
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_rate_changed' THEN 'activation-rate-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_profile_changed' THEN 'activation-profile-changed'
      WHEN v_state = '23514' AND v_constraint = 'djs_calc_activation_store_rounding_changed' THEN 'activation-store-rounding-changed'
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

-- The V3 hold (file 01), every line byte for byte, plus the shapes of the four bound pricing kinds.
CREATE OR REPLACE FUNCTION public.djs_v3_authority_hold(p_owner pg_catalog.int4, p_session pg_catalog.text, p_audience pg_catalog.text, p_operation pg_catalog.uuid,
  p_target pg_catalog.int4, p_expected_revision pg_catalog.text, p_request pg_catalog.jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap interval := pg_catalog.current_setting('lock_timeout')::interval; v_kind pg_catalog.text; v_now pg_catalog.timestamptz;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' OR pg_catalog.current_setting('transaction_read_only') <> 'off' THEN
    PERFORM public.djs_grant_refuse('DG007', 'grant-serialization-missing');
  END IF;
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  -- One hold per transaction (V2: one grant per transaction).
  IF EXISTS (SELECT 1 FROM public.djs_v3_holds h WHERE h.consumed_xact = pg_catalog.pg_current_xact_id_if_assigned()) THEN
    PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
  END IF;
  v_kind := CASE WHEN p_audience = 'runtime' THEN 'runtime' ELSE public.djs_grant_kind(p_audience) END;
  -- The shape rules of djs_grant_issue (000), unchanged, plus the runtime kind.
  IF v_kind IS NULL OR p_operation IS NULL OR p_operation::pg_catalog.text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_request IS NULL OR pg_catalog.jsonb_typeof(p_request) <> 'object'
     OR p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[A-Za-z0-9-]{8,64}$'
     OR (v_kind IN ('draft-save', 'publish', 'hide', 'delete', 'restore', 'calculated-activation')
       AND (p_target IS NULL OR p_target <= 0 OR p_expected_revision IS NULL OR p_expected_revision !~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$'))
     OR (v_kind IN ('collection-move', 'move-receipt') AND (p_target IS NULL OR p_target <= 0 OR p_expected_revision IS NOT NULL))
     OR (v_kind IN ('create', 'operation-receipt', 'creation-receipt', 'runtime') AND (p_target IS NOT NULL OR p_expected_revision IS NOT NULL))
     -- R29-S3b (S3-D13, ticket §14 E2): the four bound pricing kinds: a target exactly for a profile's deactivation and a rate,
     -- never an expected revision (the chain head is in the request), always a non-empty request.
     OR (v_kind IN ('rate-profile-create', 'store-rules-set') AND (p_target IS NOT NULL OR p_expected_revision IS NOT NULL OR p_request = '{}'::pg_catalog.jsonb))
     OR (v_kind IN ('rate-profile-deactivate', 'exchange-rate-set') AND (p_target IS NULL OR p_target <= 0 OR p_expected_revision IS NOT NULL OR p_request = '{}'::pg_catalog.jsonb))
     OR (v_kind IN ('publish', 'hide', 'delete', 'operation-receipt', 'creation-receipt', 'runtime') AND p_request <> '{}'::pg_catalog.jsonb) THEN
    PERFORM public.djs_grant_refuse('DG001', 'grant-request-invalid');
  END IF;
  -- The authority locks, in the order gate → owner → session (000/040's fence → owner → session), all FOR SHARE.
  PERFORM 1 FROM public.djs_v3_write_gate g WHERE g.id = 1 AND g.open FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG007', 'grant-fenced');
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
  END IF;
  PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.users_sessions s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN
      PERFORM public.djs_grant_refuse('DG002', 'grant-refused');
    END IF;
  END IF;
  -- The owner's hold lock, last (advisory 212, as 211 in djs_grant_issue): concurrent holds of one owner serialize,
  -- and each count below (a new READ COMMITTED snapshot) sees the holds committed before it.
  PERFORM pg_catalog.pg_advisory_xact_lock(212, p_owner);
  v_now := pg_catalog.clock_timestamp();
  IF (SELECT pg_catalog.count(*) FROM public.djs_v3_holds h WHERE h.session_id = p_session AND h.taken_at > v_now - interval '60 seconds') >= 60
     OR (SELECT pg_catalog.count(*) FROM public.djs_v3_holds h WHERE h.owner_id = p_owner AND h.taken_at > v_now - interval '60 seconds') >= 300 THEN
    PERFORM public.djs_grant_refuse('DG008', 'grant-rate-limited');
  END IF;
  INSERT INTO public.djs_v3_holds (consumed_xact, audience, operation_kind, owner_id, session_id, operation_id, target_id, expected_revision, request_fingerprint, taken_at)
  VALUES (pg_catalog.pg_current_xact_id(), p_audience, v_kind, p_owner, p_session, p_operation, p_target, p_expected_revision,
    public.djs_grant_fingerprint(v_kind, p_target, p_expected_revision, p_request), v_now);
END
$fn$;

REVOKE ALL ON FUNCTION public.djs_r29_pricing_hold(integer, boolean, integer, integer, integer), public.djs_r29_profile_create(integer, text, uuid, text, text),
  public.djs_r29_profile_deactivate(integer, text, uuid, integer), public.djs_r29_rate_set(integer, text, uuid, integer, text, text, text, integer, integer),
  public.djs_r29_store_rules_set(integer, text, uuid, jsonb, integer, integer) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_pricing;
ALTER FUNCTION public.djs_r29_pricing_hold(integer, boolean, integer, integer, integer) OWNER TO djs_runtime_pricing;
ALTER FUNCTION public.djs_r29_profile_create(integer, text, uuid, text, text) OWNER TO djs_runtime_pricing;
ALTER FUNCTION public.djs_r29_profile_deactivate(integer, text, uuid, integer) OWNER TO djs_runtime_pricing;
ALTER FUNCTION public.djs_r29_rate_set(integer, text, uuid, integer, text, text, text, integer, integer) OWNER TO djs_runtime_pricing;
ALTER FUNCTION public.djs_r29_store_rules_set(integer, text, uuid, jsonb, integer, integer) OWNER TO djs_runtime_pricing;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_pricing;
GRANT EXECUTE ON FUNCTION public.djs_r29_pricing_hold(integer, boolean, integer, integer, integer), public.djs_r29_profile_create(integer, text, uuid, text, text),
  public.djs_r29_profile_deactivate(integer, text, uuid, integer), public.djs_r29_rate_set(integer, text, uuid, integer, text, text, text, integer, integer),
  public.djs_r29_store_rules_set(integer, text, uuid, jsonb, integer, integer) TO djs_v3_manager;
GRANT EXECUTE ON FUNCTION public.djs_r29_pricing_hold(integer, boolean, integer, integer, integer) TO djs_product_editor;
REVOKE djs_product_editor FROM CURRENT_USER GRANTED BY CURRENT_USER;
REVOKE djs_v3_authority FROM CURRENT_USER GRANTED BY CURRENT_USER;

-- Self-check before recording the file: the five new definers as defined (owner djs_runtime_pricing, SECURITY DEFINER,
-- the pinned search_path, PUBLIC and the storefront excluded, EXECUTE exactly as granted), the replaced ones keep their
-- owners, djs_runtime_pricing is NOLOGIN with no CREATE, and the installer keeps no SET or INHERIT membership it granted
-- itself here.
DO $check$
DECLARE problem pg_catalog.text;
BEGIN
  SELECT pg_catalog.string_agg(f.oid::pg_catalog.regprocedure::pg_catalog.text, ', ') INTO problem
  FROM pg_catalog.pg_proc f
  WHERE f.oid IN ('public.djs_r29_pricing_hold(integer,boolean,integer,integer,integer)'::pg_catalog.regprocedure,
                  'public.djs_r29_profile_create(integer,text,uuid,text,text)'::pg_catalog.regprocedure,
                  'public.djs_r29_profile_deactivate(integer,text,uuid,integer)'::pg_catalog.regprocedure,
                  'public.djs_r29_rate_set(integer,text,uuid,integer,text,text,text,integer,integer)'::pg_catalog.regprocedure,
                  'public.djs_r29_store_rules_set(integer,text,uuid,jsonb,integer,integer)'::pg_catalog.regprocedure)
    AND (NOT f.prosecdef OR pg_catalog.pg_get_userbyid(f.proowner) <> 'djs_runtime_pricing'
      OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::pg_catalog.text[]
      OR NOT pg_catalog.has_function_privilege('djs_v3_manager', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('djs_v3_storefront', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('public', f.oid, 'EXECUTE')
      OR pg_catalog.has_function_privilege('djs_product_editor', f.oid, 'EXECUTE')
         <> (f.oid = 'public.djs_r29_pricing_hold(integer,boolean,integer,integer,integer)'::pg_catalog.regprocedure));
  IF problem IS NOT NULL OR (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc f WHERE f.proowner = 'djs_runtime_pricing'::pg_catalog.regrole) <> 5 THEN
    RAISE EXCEPTION 'V3 install: the R-29 pricing definers are not as reviewed: %', coalesce(problem, 'djs_runtime_pricing must own exactly the five');
  END IF;
  IF pg_catalog.pg_get_userbyid((SELECT f.proowner FROM pg_catalog.pg_proc f WHERE f.oid = 'public.djs_product_activate_calculated_price(integer,text,uuid,integer,text,integer,integer,integer,text,integer,integer,text,text,text,numeric,numeric,numeric,text,text,text,text)'::pg_catalog.regprocedure)) <> 'djs_product_editor'
     OR pg_catalog.pg_get_userbyid((SELECT f.proowner FROM pg_catalog.pg_proc f WHERE f.oid = 'public.djs_v3_authority_hold(integer,text,text,uuid,integer,text,jsonb)'::pg_catalog.regprocedure)) <> 'djs_v3_authority' THEN
    RAISE EXCEPTION 'V3 install: a replaced definer changed owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = 'djs_runtime_pricing'
             AND (r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls OR r.rolinherit))
     OR pg_catalog.has_schema_privilege('djs_runtime_pricing', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'V3 install: djs_runtime_pricing is not a restricted NOLOGIN owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles me ON me.rolname = current_user
             WHERE m.roleid IN ('djs_v3_authority'::pg_catalog.regrole, 'djs_product_editor'::pg_catalog.regrole)
               AND m.member = me.oid AND m.grantor = me.oid AND (m.set_option OR m.inherit_option)) THEN
    RAISE EXCEPTION 'V3 install: the installer kept a SET or INHERIT membership in djs_v3_authority or djs_product_editor';
  END IF;
END
$check$;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (19, '19-r29-multi-currency.sql');
COMMIT;
