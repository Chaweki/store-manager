-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The store-currency change for the Manager runtime.
-- The Manager's database login has no right to change the store currency. As
-- for the product writes and authentication, each such write is a SECURITY
-- DEFINER function (NOLOGIN owner, pinned, checked by the verifier) and
-- Payload's path for it is retired: the product and activation writes go
-- through the writer, the media and currency writes through the Manager
-- runtime.
--
-- V2 applied this file as the SUPERUSER database administrator, after
-- 030-runtime-auth.sql (its verifier checks this file too), on a marked
-- disposable test database or on a database the operator confirmed by name;
-- here the install guard below confirms the target. Send it with LF line
-- endings. Never on a shared or developer database.
--
-- What it adds:
-- 1. the NOLOGIN owner djs_runtime_currency: it owns this function and nothing
--    else; it may change the store currency row's currency and timestamps,
--    remove the global's /admin edit locks, read the price columns the store
--    currency's setting guard (an invoker trigger) reads, and read and lock FOR SHARE the
--    owner and session rows (UPDATE on one inert column of each, as
--    djs_product_editor: no function updates them);
-- 2. djs_store_currency_set(owner, session, currency), EXECUTE for
--    djs_v205_runtime only: the write of Payload 3.90.2's
--    `updateGlobal({ slug: 'store-currency', data: { currency } })`
--    for the store-currency route
--    (src/app/(manager)/manager/api/store-currency/route.ts), in one
--    transaction, in the total lock order of every write (owner → session →
--    207209 → row):
--    - every lock wait capped at 5 s (55P03, nothing written);
--    - the owner row FOR SHARE (an active owner) and its live session row FOR
--      SHARE, both held until the transaction ends;
--    - checkDocumentLockStatus: the global's edit locks (payload_locked_documents
--      rows whose global_slug is 'store-currency') are deleted, as Payload's
--      Local API (overrideLock true) always does before the write;
--    - the row: `currency`, `updated_at` = now (milliseconds, as Payload's
--      JavaScript clock), `created_at` = the same now where it was still NULL
--      (Payload's "ensure global has createdAt"). The store currency's
--      statement trigger takes advisory lock 207209 (after the users locks:
--      001's deadlock rule) and refuses anything but READ COMMITTED; the row
--      guard refuses a change of currency while any product row or retained
--      version holds a price (SQLSTATE 23514, constraint djs_currency_guard).
--      Both stay the authority; this function adds no rule of its own.
--
-- What a compromised runtime can do with it: set the store currency to one of
-- the four authorized codes while it presents a live session of an active owner
-- and no price exists (it holds the signing key and reads session ids, so this
-- is a check of state, not of identity). It cannot change it while a price
-- exists, write any other column or table, or bypass the guards.
--
-- Errors: fixed messages, no values: DS001 invalid input; DS002 authority
-- refused; DS007 state unreadable (no singleton row); 23514 djs_currency_guard
-- (priced records exist); 55P03 a lock wait past the cap. Any refusal aborts the
-- statement: nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 10 of the profile).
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
    RAISE EXCEPTION 'V3 install: 10-060-store-currency.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql' THEN
    RAISE EXCEPTION 'V3 install: 10-060-store-currency.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE ROLE djs_runtime_currency NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_runtime_currency;
-- Authority: read the owner and session rows, and lock them FOR SHARE (UPDATE on one inert column each).
GRANT SELECT (id, role, active), UPDATE (updated_at) ON public.users TO djs_runtime_currency;
GRANT SELECT (id, _parent_id, expires_at), UPDATE (_order) ON public.users_sessions TO djs_runtime_currency;
-- The write, and the global's edit locks.
GRANT SELECT (id, currency, created_at), UPDATE (currency, updated_at, created_at) ON public.store_currency TO djs_runtime_currency;
GRANT SELECT (id, global_slug), DELETE ON public.payload_locked_documents TO djs_runtime_currency;
-- The store currency's setting guard (djs_currency_setting_guard, invoker) reads every priced column.
GRANT SELECT (price_minor, custom_price_minor, calculated_price_minor) ON public.jewelry_products TO djs_runtime_currency;
GRANT SELECT (version_price_minor, version_custom_price_minor, version_calculated_price_minor) ON public._jewelry_products_v TO djs_runtime_currency;

CREATE FUNCTION public.djs_store_currency_set(p_owner pg_catalog.int4, p_session pg_catalog.text, p_currency pg_catalog.text) RETURNS pg_catalog.text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_now pg_catalog.timestamptz; v_saved pg_catalog.text;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_currency IS NULL OR p_currency NOT IN ('EUR', 'USD', 'AED', 'DZD') OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'store-currency-input-invalid' USING ERRCODE = 'DS001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-currency-authority-refused' USING ERRCODE = 'DS002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-currency-authority-refused' USING ERRCODE = 'DS002';
  END IF;
  -- Payload's checkDocumentLockStatus for a global: its lock documents (their relation rows cascade).
  DELETE FROM public.payload_locked_documents AS l WHERE l.global_slug = 'store-currency';
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  UPDATE public.store_currency AS c SET currency = p_currency::public.enum_store_currency_currency, updated_at = v_now, created_at = COALESCE(c.created_at, v_now)
    WHERE c.id = 1 RETURNING c.currency::pg_catalog.text INTO v_saved;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-currency-state-unreadable' USING ERRCODE = 'DS007';
  END IF;
  RETURN v_saved;
END
$fn$;

REVOKE ALL ON FUNCTION public.djs_store_currency_set(integer, text, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_currency;
ALTER FUNCTION public.djs_store_currency_set(integer, text, text) OWNER TO djs_runtime_currency;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_currency;
GRANT EXECUTE ON FUNCTION public.djs_store_currency_set(integer, text, text) TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (10, '10-060-store-currency.sql');
COMMIT;
