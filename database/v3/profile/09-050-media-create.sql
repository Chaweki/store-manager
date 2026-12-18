-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The photo record of an upload, for the Manager runtime.
-- The Manager's database login has no right to insert photo rows. As for the
-- product writes and authentication, each such write is a SECURITY DEFINER
-- function (NOLOGIN owner, pinned, checked by the verifier) and Payload's path
-- for it is retired: the product and activation writes go through the writer,
-- the media and currency writes through the Manager runtime.
--
-- V2 applied this file as the SUPERUSER database administrator, after
-- 030-runtime-auth.sql (its verifier checks this file too), on a marked
-- disposable test database or on a database the operator confirmed by name;
-- here the install guard below confirms the target. Send it with LF line
-- endings. Never on a shared or developer database.
--
-- What it adds:
-- 1. the NOLOGIN owner djs_runtime_media: it owns this function and nothing
--    else; it may insert photo rows (the columns below, and the id sequence)
--    and read their id and file name, and read and lock FOR SHARE the owner and
--    session rows (UPDATE on one inert column of each, as djs_product_editor: no
--    function updates them). It can never update or delete a photo row;
-- 2. djs_media_create(owner, session, filename, mime type, file size, width,
--    height, French and Arabic descriptions), EXECUTE for djs_v205_runtime only:
--    the row Payload 3.90.2's `create({ collection: 'jewelry-media', file })`
--    inserted for the Manager's upload (POST /manager/api/photos), in one
--    transaction, in the total lock order of every write (file name
--    reservation → owner → session → row):
--    - every lock wait capped at 5 s (55P03, nothing written);
--    - the file name's reservation: transaction advisory lock (210, hashtext of
--      the name). The Manager takes it before it checks the name is free and
--      stores the file, and holds it until this transaction ends (taken again
--      here, it never waits); so no two uploads store or record one name at once;
--    - the owner row FOR SHARE (an active owner) and its live session row FOR
--      SHARE, both held until the transaction ends;
--    - the row Payload wrote, every value fixed here but the arguments:
--      `url` = '/api/jewelry-media/file/' || name (Payload's relative file URL; the
--      name's characters need no URL encoding), `focal_x` = `focal_y` = 50
--      (Payload's default focal point on create), `prefix` = '' (the storage
--      plugin's normalized prefix), `created_at` = `updated_at` = now
--      (milliseconds, as Payload's JavaScript clock); `thumbnail_u_r_l`,
--      `_objectkey` and `owner_product_id` stay NULL (no size, no client upload,
--      attached to nothing). A name already recorded is refused (the unique
--      index `jewelry_media_filename_idx`; ON CONFLICT, so nothing is written).
--    The file itself is validated, sanitized and stored by Node before this call
--    (src/cms/native-photo-upload.ts); this function checks only that the values
--    are those a valid upload can have: a plain file name whose extension
--    matches the type, a JPEG, PNG or WebP type, a size up to the stored-bytes
--    cap and 400 to 8000 pixels per side.
--    Deadlock rule (001): it takes neither 207209 nor any lock after the users
--    locks but the row's own.
--
-- What a compromised runtime can do with it: record a photo row for a plain file
-- name no row uses yet (pointing at whatever object storage holds under that
-- name), while it presents a live session of an active owner (it holds the
-- signing key and reads session ids, so this is a check of state, not of
-- identity). It cannot update, delete or claim a photo, attach it to a product,
-- set its storage prefix or object key, or write any other table.
--
-- Errors: fixed messages, no values: DM001 invalid input; DM002 authority
-- refused; DM006 file name already recorded; 55P03 a lock wait past the cap.
-- Any refusal aborts the statement: nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 9 of the profile).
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
    RAISE EXCEPTION 'V3 install: 09-050-media-create.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql,8:08-040-collection-delete.sql' THEN
    RAISE EXCEPTION 'V3 install: 09-050-media-create.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE ROLE djs_runtime_media NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_runtime_media;
-- Authority: read the owner and session rows, and lock them FOR SHARE (UPDATE on one inert column each).
GRANT SELECT (id, role, active), UPDATE (updated_at) ON public.users TO djs_runtime_media;
GRANT SELECT (id, _parent_id, expires_at), UPDATE (_order) ON public.users_sessions TO djs_runtime_media;
-- The insert: these columns only (the others keep their defaults), its id, and the name it is unique on.
GRANT SELECT (id, filename), INSERT (alt_fr, alt_ar, updated_at, created_at, url, filename, mime_type, filesize, width, height, focal_x, focal_y, prefix)
  ON public.jewelry_media TO djs_runtime_media;
GRANT USAGE ON SEQUENCE public.jewelry_media_id_seq TO djs_runtime_media;

CREATE FUNCTION public.djs_media_create(p_owner pg_catalog.int4, p_session pg_catalog.text, p_filename pg_catalog.text, p_mime_type pg_catalog.text,
  p_filesize pg_catalog.int4, p_width pg_catalog.int4, p_height pg_catalog.int4, p_alt_fr pg_catalog.text, p_alt_ar pg_catalog.text) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
  v_now pg_catalog.timestamptz; v_id pg_catalog.int4;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR p_filename IS NULL OR pg_catalog.length(p_filename) > 255 OR p_filename !~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' OR pg_catalog.strpos(p_filename, '..') > 0
     OR p_mime_type IS NULL OR NOT ((p_mime_type = 'image/jpeg' AND p_filename ~* '[.]jpe?g$') OR (p_mime_type = 'image/png' AND p_filename ~* '[.]png$')
       OR (p_mime_type = 'image/webp' AND p_filename ~* '[.]webp$'))
     OR p_filesize IS NULL OR p_filesize < 1 OR p_filesize > 4400000
     OR p_width IS NULL OR p_width < 400 OR p_width > 8000 OR p_height IS NULL OR p_height < 400 OR p_height > 8000
     OR pg_catalog.length(p_alt_fr) > 40000 OR pg_catalog.length(p_alt_ar) > 40000 THEN
    RAISE EXCEPTION 'media-create-input-invalid' USING ERRCODE = 'DM001';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(210, pg_catalog.hashtext(p_filename));
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media-create-authority-refused' USING ERRCODE = 'DM002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'media-create-authority-refused' USING ERRCODE = 'DM002';
  END IF;
  v_now := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  INSERT INTO public.jewelry_media AS m (alt_fr, alt_ar, updated_at, created_at, url, filename, mime_type, filesize, width, height, focal_x, focal_y, prefix)
  VALUES (p_alt_fr, p_alt_ar, v_now, v_now, '/api/jewelry-media/file/' || p_filename, p_filename, p_mime_type, p_filesize, p_width, p_height, 50, 50, '')
  ON CONFLICT (filename) DO NOTHING
  RETURNING m.id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'media-filename-taken' USING ERRCODE = 'DM006';
  END IF;
  RETURN v_id;
END
$fn$;

REVOKE ALL ON FUNCTION public.djs_media_create(integer, text, text, text, integer, integer, integer, text, text) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_media;
ALTER FUNCTION public.djs_media_create(integer, text, text, text, integer, integer, integer, text, text) OWNER TO djs_runtime_media;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_media;
GRANT EXECUTE ON FUNCTION public.djs_media_create(integer, text, text, text, integer, integer, integer, text, text) TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (9, '09-050-media-create.sql');
COMMIT;
