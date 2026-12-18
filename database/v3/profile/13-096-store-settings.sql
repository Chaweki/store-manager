-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The store-settings save for the Manager runtime.
-- The store-settings definer keeps the existing session and password security boundaries: its ownership, grants,
-- revision checks, session validation and inability to bypass authorization are verified on a disposable PostgreSQL
-- database. It extends those rules with a database function, its pin, a replaced djs_runtime_verify() and an upgrade
-- step for installed databases.
--
-- V2 applied this file as the SUPERUSER database administrator AFTER 095-owner-account.sql (this file replaces the
-- djs_runtime_verify() that 095 wrote): the installer's last file on a new installation and, on an installed database,
-- its upgrade step after 095's; on a marked disposable test database or on a database the operator confirmed by name.
-- Here the install guard below confirms the target. It needs migration 20261120_120000_m8_store_settings. Send it with
-- LF line endings. Never on a shared or developer database.
--
-- What it adds:
-- 1. to djs_runtime_currency (060), which now owns the store-level settings definers: SELECT of the row's id and
--    revision, and UPDATE of its five values, its revision and updated_at, nothing else (never id or created_at);
-- 2. to djs_v205_runtime: SELECT on store_settings (a staged profile installed before the table exists did not grant
--    it; the read is public storefront information), and no write;
-- 3. djs_store_settings_set(owner, session, revision, name_fr, name_ar, whatsapp, enquiry_email, appointment_url),
--    owned by djs_runtime_currency, EXECUTE for djs_v205_runtime only. In one transaction, in the total lock order of
--    every write (owner → session → row; the Manager takes the runtime authority hold, fence first, before it calls
--    this function):
--    - every lock wait capped at 5 s (55P03, nothing written);
--    - the owner row FOR SHARE (an active owner) and its live session row FOR SHARE, both held until the transaction
--      ends;
--    - the singleton row FOR UPDATE, then its revision compared with the one the save read: another save that came
--      first is refused (DS005), so a second tab never overwrites silently;
--    - the five values, the next revision and updated_at (milliseconds). The table's CHECK constraints (the stored
--      form of src/domain/store-settings.ts) stay the authority on every value; a refused value is SQLSTATE 23514 on
--      a store_settings_* constraint, and this function adds no rule of its own;
-- 4. djs_runtime_verify() replaced: djs_runtime_currency may also make the writes of 1., and the runtime may not write
--    store_settings directly; otherwise 095's text, unchanged;
-- 5. the function's pin in djs_v205_reviewed_definers; then every verifier, as the pin file (090) ends.
--
-- What a compromised runtime can now do besides 060's list. It holds the session signing key and reads session ids,
-- so the session check is a check of state, not of identity. While it presents a live session of an active owner, it
-- CAN replace the five public values (name, WhatsApp, e-mail, appointment link) with any that the table's constraints
-- accept. It still CANNOT write any other column or table through this function, change the row's id or creation
-- date, delete the row, skip the revision check, write without a live owner session, or write store_settings
-- directly.
--
-- Errors: fixed messages, no values: DS001 invalid input; DS002 authority refused; DS005 the revision is stale;
-- DS007 state unreadable (no singleton row); 23514 a value a store_settings_* constraint refuses; 55P03 a lock wait
-- past the cap. Any refusal aborts the statement: nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 13 of the profile).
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
    RAISE EXCEPTION 'V3 install: 13-096-store-settings.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql,12:12-095-owner-account.sql' THEN
    RAISE EXCEPTION 'V3 install: 13-096-store-settings.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

-- The save: the row's key and revision are read (WHERE, FOR UPDATE, RETURNING); its five values, revision and
-- updated_at are written. Never id or created_at; no INSERT, DELETE or TRUNCATE.
GRANT SELECT (id, revision), UPDATE (name_fr, name_ar, whatsapp, enquiry_email, appointment_url, revision, updated_at) ON public.store_settings
  TO djs_runtime_currency;
-- The Manager reads the settings (src/server/modules/store/settings.ts); it writes them only through the function below.
GRANT SELECT ON public.store_settings TO djs_v3_manager;

-- The save of the five values, if the row is still at p_revision. Returns the new revision.
CREATE FUNCTION public.djs_store_settings_set(p_owner pg_catalog.int4, p_session pg_catalog.text, p_revision pg_catalog.int4,
  p_name_fr pg_catalog.text, p_name_ar pg_catalog.text, p_whatsapp pg_catalog.text, p_enquiry_email pg_catalog.text,
  p_appointment_url pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_revision pg_catalog.int4;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_revision IS NULL OR p_revision <= 0 OR p_name_fr IS NULL OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'store-settings-input-invalid' USING ERRCODE = 'DS001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-settings-authority-refused' USING ERRCODE = 'DS002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-settings-authority-refused' USING ERRCODE = 'DS002';
  END IF;
  -- The row is locked before its revision is compared: a concurrent save waits here, then sees the new revision.
  SELECT t.revision INTO v_revision FROM public.store_settings AS t WHERE t.id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'store-settings-state-unreadable' USING ERRCODE = 'DS007';
  END IF;
  IF v_revision <> p_revision THEN
    RAISE EXCEPTION 'store-settings-revision-stale' USING ERRCODE = 'DS005';
  END IF;
  UPDATE public.store_settings AS t SET name_fr = p_name_fr, name_ar = p_name_ar, whatsapp = p_whatsapp, enquiry_email = p_enquiry_email,
    appointment_url = p_appointment_url, revision = v_revision + 1, updated_at = pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp())
    WHERE t.id = 1 RETURNING t.revision INTO v_revision;
  RETURN v_revision;
END
$fn$;

-- 095's catalogue check, unchanged but for djs_runtime_currency's allowed writes (the store settings save of this file)
-- and store_settings among the tables the runtime may not write directly.


REVOKE ALL ON FUNCTION public.djs_store_settings_set(integer, text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_currency;
ALTER FUNCTION public.djs_store_settings_set(integer, text, integer, text, text, text, text, text) OWNER TO djs_runtime_currency;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_currency;
GRANT EXECUTE ON FUNCTION public.djs_store_settings_set(integer, text, integer, text, text, text, text, text) TO djs_v3_manager;

-- The function's pin (the pin method: the sha256 of the exact pg_get_functiondef() text, printed under search_path
-- pg_catalog, pg_temp with quote_all_identifiers off, PostgreSQL 16). A pin fixes one definition: change it only
-- together with that definition.

INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (13, '13-096-store-settings.sql');
COMMIT;
