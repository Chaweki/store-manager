-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- Owner account self-service: definers for the owner's password change and for the sign-out of the owner's other
-- sessions. In « Compte et sécurité », « Changer le mot de passe » takes the current and the new password, and the
-- change signs out every other session; « Déconnecter les autres sessions » is its own action; unlock and deactivation
-- stay with the operator (a locked-out owner cannot sign in to unlock, and deactivating the only owner would lock the
-- store). This extends the session and password security rules with a database function, its pin, and an upgrade step
-- for installed databases.
--
-- V2 applied this file as the SUPERUSER database administrator AFTER its definer pins (090): the installer's last file
-- on a new installation and, on an installed database, its upgrade step; on a marked disposable test database or on a
-- database the operator confirmed by name. Here the install guard below confirms the target. Send it with LF line
-- endings. Never on a shared or developer database.
--
-- What it adds:
-- 1. to djs_runtime_auth (030), UPDATE on users.hash and users.salt, nothing else;
-- 2. two SECURITY DEFINER functions owned by djs_runtime_auth, EXECUTE for djs_v205_runtime only, in 030's lock order
--    (owner row first, FOR NO KEY UPDATE, then its session rows; every lock wait capped at 5 s):
--    - djs_auth_change_password: after Node verified the current password (an attempt reserved by
--      djs_auth_reserve_for_session and so counted by the lockout) and hashed the new one, under the owner lock: the
--      row still is an active owner with the hash and salt that were checked; the session making the change is live
--      and the owner's; the guarded reset of the counter, refused when other attempts locked the account meanwhile;
--      then the new hash and salt (the current `pbkdf2-sha256-v1` format only); then the DELETE of every other
--      session of the owner. Returns how many sessions it ended. The current session stays;
--    - djs_auth_end_other_sessions: under the owner lock, for a live session of an active owner, the DELETE of every
--      other session of that owner. Returns how many it ended;
-- 3. djs_runtime_verify() replaced, allowing djs_runtime_auth's two new column privileges; otherwise unchanged;
-- 4. the two functions' pins in djs_v205_reviewed_definers; then every verifier, as the pin file (090) ends.
--
-- What a compromised runtime can now do besides 030's list. It holds the session signing key and reads the stored hash
-- and salt, and the password check runs in Node, so the compare-and-set on the checked hash does not stop it. With a
-- live session it CAN replace the owner's password hash with one of its choice, ending the owner's other sessions, and
-- so keep the owner out until an operator resets the password. It CAN end the owner's other sessions. It still CANNOT
-- change an owner's role, activity or e-mail, write a hash in another format, create an account, keep a session beyond
-- 8 hours, or write any other table through these functions; it holds no direct DML on users or users_sessions.
--
-- Errors: fixed messages, no values: DA001 invalid input; DA003 credentials refused (the row changed, is no longer an
-- active owner, or other attempts locked it); DA004 the session making the request is gone; 55P03 a lock wait past
-- the 5 s cap. Any refusal aborts the statement: nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 12 of the profile).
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
    RAISE EXCEPTION 'V3 install: 12-095-owner-account.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql,9:09-050-media-create.sql,10:10-060-store-currency.sql,11:11-070-calculated-activation.sql' THEN
    RAISE EXCEPTION 'V3 install: 12-095-owner-account.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

GRANT UPDATE (hash, salt) ON public.users TO djs_runtime_auth;

-- After Node verified the current password against p_hash and p_salt (the reservation of djs_auth_reserve_for_session
-- left the counter at p_attempts) and hashed the new one: the password change, under the owner lock. Returns how many
-- other sessions of the owner it ended; the session p_session stays.
CREATE FUNCTION public.djs_auth_change_password(p_owner pg_catalog.int4, p_session pg_catalog.text, p_hash pg_catalog.text, p_salt pg_catalog.text,
  p_attempts pg_catalog.text, p_new_hash pg_catalog.text, p_new_salt pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  row_role pg_catalog.text; row_active pg_catalog.bool; row_hash pg_catalog.text; row_salt pg_catalog.text; locked pg_catalog.bool; ended pg_catalog.int4;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_hash IS NULL OR p_salt IS NULL OR p_attempts IS NULL OR p_attempts !~ '^[0-9]{1,9}$'
     OR p_session IS NULL OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_new_hash IS NULL OR p_new_hash !~ '^pbkdf2-sha256-v1:[0-9a-f]{64}$' OR p_new_salt IS NULL OR p_new_salt !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  SELECT u.role::pg_catalog.text, u.active, u.hash, u.salt, (u.lock_until IS NOT NULL AND u.lock_until > pg_catalog.clock_timestamp())
    INTO row_role, row_active, row_hash, row_salt, locked
    FROM public.users AS u WHERE u.id = p_owner FOR NO KEY UPDATE;
  IF NOT FOUND OR row_role IS DISTINCT FROM 'owner' OR row_active IS NOT TRUE OR row_hash IS DISTINCT FROM p_hash OR row_salt IS DISTINCT FROM p_salt THEN
    RAISE EXCEPTION 'auth-credentials-refused' USING ERRCODE = 'DA003';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s.id = p_session AND s._parent_id = p_owner AND s.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'auth-session-refused' USING ERRCODE = 'DA004';
  END IF;
  -- Only this attempt since its reservation: clear the counter (and a lock only it set). Other attempts since: keep
  -- their count, and refuse if they locked the account (030's djs_auth_start_session rule).
  UPDATE public.users AS u SET login_attempts = 0, lock_until = NULL WHERE u.id = p_owner AND u.login_attempts = p_attempts::pg_catalog.numeric;
  IF NOT FOUND AND locked THEN
    RAISE EXCEPTION 'auth-credentials-refused' USING ERRCODE = 'DA003';
  END IF;
  UPDATE public.users AS u SET hash = p_new_hash, salt = p_new_salt WHERE u.id = p_owner;
  DELETE FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id <> p_session;
  GET DIAGNOSTICS ended = ROW_COUNT;
  RETURN ended;
END
$fn$;

-- The sign-out of the owner's other sessions, from a live session of an active owner, under the owner lock. Returns how
-- many it ended; the session p_session stays.
CREATE FUNCTION public.djs_auth_end_other_sessions(p_owner pg_catalog.int4, p_session pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  row_role pg_catalog.text; row_active pg_catalog.bool; ended pg_catalog.int4;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  SELECT u.role::pg_catalog.text, u.active INTO row_role, row_active FROM public.users AS u WHERE u.id = p_owner FOR NO KEY UPDATE;
  IF NOT FOUND OR row_role IS DISTINCT FROM 'owner' OR row_active IS NOT TRUE THEN
    RAISE EXCEPTION 'auth-session-refused' USING ERRCODE = 'DA004';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s.id = p_session AND s._parent_id = p_owner AND s.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'auth-session-refused' USING ERRCODE = 'DA004';
  END IF;
  DELETE FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id <> p_session;
  GET DIAGNOSTICS ended = ROW_COUNT;
  RETURN ended;
END
$fn$;

-- 030's catalogue check, unchanged but for djs_runtime_auth's allowed writes: the two password columns of this file.


REVOKE ALL ON FUNCTION public.djs_auth_change_password(integer, text, text, text, text, text, text), public.djs_auth_end_other_sessions(integer, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_change_password(integer, text, text, text, text, text, text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_end_other_sessions(integer, text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT EXECUTE ON FUNCTION public.djs_auth_change_password(integer, text, text, text, text, text, text), public.djs_auth_end_other_sessions(integer, text)
  TO djs_v3_manager;

-- The pins of the two functions (the pin method: the sha256 of the exact pg_get_functiondef() text, printed under
-- search_path pg_catalog, pg_temp with quote_all_identifiers off, PostgreSQL 16). A pin fixes one definition: change it
-- only together with that definition.

INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (12, '12-095-owner-account.sql');
COMMIT;
