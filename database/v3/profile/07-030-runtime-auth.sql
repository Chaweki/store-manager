-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- Authentication definers for the Manager runtime.
-- Sign-in must write users (failed-attempt counter, lock) and users_sessions
-- (create/refresh/delete own session), while the Manager's database login has
-- no direct write there. Those writes go through SECURITY DEFINER functions
-- owned by a NOLOGIN role, EXECUTE for the runtime only, pinned and checked by
-- the verifier (database/v3/expected-contract.json) — the same pattern as the
-- product writes. The runtime keeps zero direct DML on users/users_sessions.
--
-- V2 applied this file as the SUPERUSER database administrator, after the
-- staged roles (which grant the runtime no write on users_sessions) and
-- 001-product-editor.sql, on a marked disposable test database or on a
-- database the operator confirmed by name; here the install guard below
-- confirms the target. Send it with LF line endings (database/v3/install.ts
-- does). Never on a shared or developer database.
--
-- What it adds:
-- 1. the NOLOGIN owner djs_runtime_auth: it owns these functions and nothing
--    else; no member, no membership, no CREATE; on users it may read the
--    columns sign-in needs and update only login_attempts and lock_until (also
--    what its FOR NO KEY UPDATE owner lock needs); on users_sessions it may
--    read, insert and delete. It can never write role, active, email, hash or
--    salt, extend a session, or touch any other table;
-- 2. five SECURITY DEFINER functions, EXECUTE for djs_v205_runtime only: the
--    exact writes the native authentication module (src/server/auth)
--    made with direct DML, in the same order and lock order (owner row first,
--    FOR NO KEY UPDATE, then its session rows; every lock wait capped at 5 s):
--    - djs_auth_reserve_by_email: one sign-in attempt, counted before the
--      password is checked (the lockout: the fifth locks for 15 minutes);
--    - djs_auth_reserve_for_session: the same for a re-authentication of a live
--      session;
--    - djs_auth_start_session: after Node verified the password, under the
--      owner lock: the row still is an active owner with the hash and salt that
--      were checked, the guarded reset of the counter, the refusal when other
--      attempts locked the account meanwhile, optionally the rotation of the
--      current session out (re-authentication), the pruning of expired rows,
--      and the INSERT of the new session (8 h, database time);
--    - djs_auth_release_attempt:
--      after a verified password whose session transaction failed without a
--      refusal, the attempt that reservation counted is taken back, on the
--      reset's guard (the counter still holds the value it left);
--    - djs_auth_sign_out: the DELETE of one session row under the owner lock.
--    Not provided, on purpose (most restrictive): refresh (no function can extend
--    a session; the Manager never exposed it), sign-out everywhere (unused), the
--    legacy-hash rehash (no function can write a password hash: a legacy hash
--    still verifies, and is no longer rewritten) and the FOR SHARE authorization
--    of the native module's `authorizeSession` (no runtime caller; under the runtime it
--    fails closed for want of UPDATE);
-- 3. djs_runtime_verify(): the catalogue check of this file and of
--    040-collection-delete.sql, run last by both.
-- The owner's password change: 095-owner-account.sql (file 12) grants this owner UPDATE on users.hash and users.salt
-- for the owner's own password change, adds two definers and replaces djs_runtime_verify().
--
-- What a compromised runtime can and cannot do with these functions. It holds
-- the session signing key and, through the staged profile's SELECT on every
-- table, it reads the stored hash and salt. Password verification runs in Node,
-- so the database cannot tell a checked password from an unchecked one:
-- - it CAN create an 8-hour session for an active owner that is not locked (or
--   whose lock it clears by passing the current counter), without the
--   password; sign out any session; count attempts and so lock an account for
--   15 minutes (as anyone can with five guesses); take back the last attempt
--   counted, and so guess online without the lockout (it needs no guess: it
--   holds the hash and salt, and can create a session without the password);
-- - it CANNOT change an owner's role, activity, e-mail, password hash or salt,
--   create an account, keep a session beyond 8 hours, create a session for an
--   inactive or missing owner, or write any other table through these
--   functions; it holds no direct DML on users or users_sessions.
-- The value is that every authority write is one of these fixed, pinned
-- statements, and that the verifiers refuse any widening.
--
-- Errors: fixed messages, no values: DA001 invalid input; DA003 credentials
-- refused (the row changed, is no longer an active owner, or other attempts
-- locked it); DA004 the session to rotate out is gone; 55P03 a lock wait past
-- the 5 s cap. Any refusal aborts the statement: nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 7 of the profile).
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
    RAISE EXCEPTION 'V3 install: 07-030-runtime-auth.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql' THEN
    RAISE EXCEPTION 'V3 install: 07-030-runtime-auth.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE ROLE djs_runtime_auth NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_runtime_auth;
GRANT SELECT (id, email, role, active, hash, salt, login_attempts, lock_until), UPDATE (login_attempts, lock_until) ON public.users TO djs_runtime_auth;
GRANT SELECT (_order, _parent_id, id, created_at, expires_at), INSERT (_order, _parent_id, id, created_at, expires_at), DELETE ON public.users_sessions TO djs_runtime_auth;
-- The runtime keeps zero direct DML on the authority tables: the staged roles do not grant it, and this revokes any
-- that a routine grant left.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.users, public.users_sessions FROM djs_v3_manager;

-- One attempt for an unlocked active owner, by e-mail (the module trims and lower-cases it, as Payload does).
-- Returns the stored hash and salt for the check in Node, and the counter as this attempt left it; no row otherwise.
CREATE FUNCTION public.djs_auth_reserve_by_email(p_email pg_catalog.text)
RETURNS TABLE(user_id pg_catalog.int4, stored_hash pg_catalog.text, stored_salt pg_catalog.text, attempts pg_catalog.text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_email IS NULL OR p_email = '' OR pg_catalog.length(p_email) > 40000 THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  WITH t AS (SELECT pg_catalog.clock_timestamp() AS now)
  UPDATE public.users AS u SET
    login_attempts = CASE WHEN u.lock_until IS NOT NULL AND u.lock_until <= t.now THEN 1 ELSE COALESCE(u.login_attempts, 0) + 1 END,
    lock_until = CASE WHEN (CASE WHEN u.lock_until IS NOT NULL AND u.lock_until <= t.now THEN 1 ELSE COALESCE(u.login_attempts, 0) + 1 END) >= 5
      THEN t.now + interval '900 seconds' ELSE NULL END
  FROM t
  WHERE u.email = p_email AND u.active AND u.role = 'owner' AND (u.lock_until IS NULL OR u.lock_until <= t.now)
  RETURNING u.id, u.hash, u.salt, u.login_attempts::pg_catalog.text INTO user_id, stored_hash, stored_salt, attempts;
  IF FOUND THEN
    RETURN NEXT;
  END IF;
END
$fn$;

-- The same, for the owner of a session that is still live (re-authentication).
CREATE FUNCTION public.djs_auth_reserve_for_session(p_owner pg_catalog.int4, p_session pg_catalog.text)
RETURNS TABLE(user_id pg_catalog.int4, stored_hash pg_catalog.text, stored_salt pg_catalog.text, attempts pg_catalog.text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  WITH t AS (SELECT pg_catalog.clock_timestamp() AS now)
  UPDATE public.users AS u SET
    login_attempts = CASE WHEN u.lock_until IS NOT NULL AND u.lock_until <= t.now THEN 1 ELSE COALESCE(u.login_attempts, 0) + 1 END,
    lock_until = CASE WHEN (CASE WHEN u.lock_until IS NOT NULL AND u.lock_until <= t.now THEN 1 ELSE COALESCE(u.login_attempts, 0) + 1 END) >= 5
      THEN t.now + interval '900 seconds' ELSE NULL END
  FROM t
  WHERE u.id = p_owner AND u.active AND u.role = 'owner' AND (u.lock_until IS NULL OR u.lock_until <= t.now)
    AND EXISTS (SELECT 1 FROM public.users_sessions AS s WHERE s.id = p_session AND s._parent_id = u.id AND s.expires_at > t.now)
  RETURNING u.id, u.hash, u.salt, u.login_attempts::pg_catalog.text INTO user_id, stored_hash, stored_salt, attempts;
  IF FOUND THEN
    RETURN NEXT;
  END IF;
END
$fn$;

-- After a verified password: the session transaction of a sign-in or re-authentication, under the owner lock.
-- p_hash and p_salt are what the password was checked against; p_attempts the counter its reservation left;
-- p_rotate_out the current session to delete (re-authentication) or NULL; p_session the new session's id (uuid v4).
CREATE FUNCTION public.djs_auth_start_session(p_owner pg_catalog.int4, p_hash pg_catalog.text, p_salt pg_catalog.text, p_attempts pg_catalog.text,
  p_rotate_out pg_catalog.text, p_session pg_catalog.uuid)
RETURNS TABLE(signed_in_at pg_catalog.timestamptz, session_expires_at pg_catalog.timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  row_role pg_catalog.text; row_active pg_catalog.bool; row_hash pg_catalog.text; row_salt pg_catalog.text; locked pg_catalog.bool; reset pg_catalog.bool;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_hash IS NULL OR p_salt IS NULL OR p_attempts IS NULL OR p_attempts !~ '^[0-9]{1,9}$' OR p_session IS NULL
     OR p_session::pg_catalog.text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR (p_rotate_out IS NOT NULL AND p_rotate_out !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  SELECT u.role::pg_catalog.text, u.active, u.hash, u.salt, (u.lock_until IS NOT NULL AND u.lock_until > pg_catalog.clock_timestamp())
    INTO row_role, row_active, row_hash, row_salt, locked
    FROM public.users AS u WHERE u.id = p_owner FOR NO KEY UPDATE;
  IF NOT FOUND OR row_role IS DISTINCT FROM 'owner' OR row_active IS NOT TRUE OR row_hash IS DISTINCT FROM p_hash OR row_salt IS DISTINCT FROM p_salt THEN
    RAISE EXCEPTION 'auth-credentials-refused' USING ERRCODE = 'DA003';
  END IF;
  -- Only this attempt since its reservation: clear the counter (and a lock only it set). Other attempts since: keep
  -- their count, and refuse if they locked the account.
  UPDATE public.users AS u SET login_attempts = 0, lock_until = NULL WHERE u.id = p_owner AND u.login_attempts = p_attempts::pg_catalog.numeric;
  reset := FOUND;
  IF NOT reset AND locked THEN
    RAISE EXCEPTION 'auth-credentials-refused' USING ERRCODE = 'DA003';
  END IF;
  IF p_rotate_out IS NOT NULL THEN
    DELETE FROM public.users_sessions AS s WHERE s.id = p_rotate_out AND s._parent_id = p_owner AND s.expires_at > pg_catalog.clock_timestamp();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'auth-session-refused' USING ERRCODE = 'DA004';
    END IF;
  END IF;
  DELETE FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.expires_at <= pg_catalog.clock_timestamp();
  WITH t AS (SELECT pg_catalog.clock_timestamp() AS now)
  INSERT INTO public.users_sessions AS s (_order, _parent_id, id, created_at, expires_at)
  SELECT COALESCE((SELECT pg_catalog.max(o._order) FROM public.users_sessions AS o WHERE o._parent_id = p_owner), 0) + 1, p_owner, p_session::pg_catalog.text,
    t.now, t.now + interval '28800 seconds'
  FROM t
  RETURNING s.created_at, s.expires_at INTO signed_in_at, session_expires_at;
  RETURN NEXT;
END
$fn$;

-- After a verified password whose session transaction failed without a refusal (a database fault, a lock wait past the
-- cap): takes back the attempt its reservation counted, in its own transaction (a database fault is not a failed
-- sign-in). Only while the counter still holds p_attempts, the value that reservation left (the guard of
-- djs_auth_start_session's reset): an attempt reserved since keeps its count, and a lock it set stays. The counter then
-- returns to its value before that reservation, unlocked (a reservation is only made unlocked). False when the guard
-- does not hold.
CREATE FUNCTION public.djs_auth_release_attempt(p_owner pg_catalog.int4, p_attempts pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_attempts IS NULL OR p_attempts !~ '^[1-9][0-9]{0,8}$' THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  UPDATE public.users AS u SET login_attempts = u.login_attempts - 1, lock_until = NULL
   WHERE u.id = p_owner AND u.login_attempts = p_attempts::pg_catalog.numeric;
  RETURN FOUND;
END
$fn$;

-- Sign-out: deletes the session's own row under the owner lock. False when the owner or the session is already gone.
CREATE FUNCTION public.djs_auth_sign_out(p_owner pg_catalog.int4, p_session pg_catalog.text) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'auth-input-invalid' USING ERRCODE = 'DA001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session;
  RETURN FOUND;
END
$fn$;

-- Catalogue check of this file and of 040-collection-delete.sql (when applied), run last by both. Invoker rights,
-- administrator-owned, executable by nobody but its owner. Also the check of 050-media-create.sql and
-- 060-store-currency.sql, run last by them too.
-- - each runtime definer owner (djs_runtime_auth; djs_runtime_collections, djs_runtime_media, djs_runtime_currency
--   when they exist): NOLOGIN, no superuser, bypass or role attributes; no member and no membership; no CREATE on any
--   schema; owns functions only;
-- - its write privileges are exactly the ones its file grants, on those tables only (none elsewhere, no TRUNCATE); no
--   sequence privilege, but USAGE (never UPDATE) on jewelry_media_id_seq for djs_runtime_media;
-- - every function it owns: in public, SECURITY DEFINER, `search_path=pg_catalog, pg_temp` only, executable by
--   djs_v205_runtime, not by PUBLIC, djs_v205_writer or any other non-superuser role, no grant option but its owner's;
-- - djs_v205_runtime: no INSERT, UPDATE, DELETE or TRUNCATE on users or users_sessions (table or column), no DELETE or
--   TRUNCATE on jewelry_collections, and no TRUNCATE on its versions (the staged profile grants DELETE on
--   _jewelry_collections_v for the native draft saves); no INSERT, UPDATE, DELETE or TRUNCATE on jewelry_media or
--   store_currency either.


REVOKE ALL ON FUNCTION public.djs_auth_reserve_by_email(text), public.djs_auth_reserve_for_session(integer, text),
  public.djs_auth_start_session(integer, text, text, text, text, uuid), public.djs_auth_release_attempt(integer, text), public.djs_auth_sign_out(integer, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_reserve_by_email(text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_reserve_for_session(integer, text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_start_session(integer, text, text, text, text, uuid) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_release_attempt(integer, text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT CREATE ON SCHEMA public TO djs_runtime_auth;
ALTER FUNCTION public.djs_auth_sign_out(integer, text) OWNER TO djs_runtime_auth;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_auth;
GRANT EXECUTE ON FUNCTION public.djs_auth_reserve_by_email(text), public.djs_auth_reserve_for_session(integer, text),
  public.djs_auth_start_session(integer, text, text, text, text, uuid), public.djs_auth_release_attempt(integer, text), public.djs_auth_sign_out(integer, text)
  TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (7, '07-030-runtime-auth.sql');
COMMIT;
