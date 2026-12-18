-- Generated file: its generator is not part of this repository; manifest.json pins its SHA-256.
-- Its functions are copied verbatim from the earlier (V2) version of this file; only the install wrapper around them
-- was rewritten.
-- Outside the install guard, the comments describe V2: they name V2's logins (djs_v205_writer, djs_v205_runtime) and
-- V2's verifiers. V3 has one Manager login, djs_v3_manager, with both logins' grants, and installs no V2 verifier, so
-- a claim about one V2 login does not hold for djs_v3_manager (it reads revisions and the epoch, as V2's runtime did).
-- The collection delete for the Manager runtime.
-- The Manager's database login has no DELETE on jewelry_collections, and the
-- verifier refuses that grant (cascaded deletes can reach protected rows).
-- Create, rename and publish work natively; delete is one SECURITY DEFINER
-- function (NOLOGIN owner, runtime EXECUTE only, pinned) that refuses a
-- collection still in use and checks owner + session in its transaction.
--
-- V2 applied this file as the SUPERUSER database administrator, after
-- 030-runtime-auth.sql (its verifier checks this file too), on a marked
-- disposable test database or on a database the operator confirmed by name;
-- here the install guard below confirms the target. Send it with LF line
-- endings. Never on a shared or developer database.
--
-- What it adds:
-- 1. the NOLOGIN owner djs_runtime_collections: it owns this function and
--    nothing else; it may delete collections, their versions and their /admin
--    edit locks, read the product columns that name a collection, and read and
--    lock FOR SHARE the owner and session rows (UPDATE on one inert column of
--    each, as djs_product_editor: no function updates them);
-- 2. djs_collection_delete(owner, session, collection), EXECUTE for
--    djs_v205_runtime only. The delete of the native `deleteCollectionNative`
--    (src/server/modules/collections/collection-writes.ts), in one transaction,
--    without its FOR UPDATE of the collection row (`lockMainForDelete`): every
--    writer of collection versions takes 207209 first (the native collection
--    writes) and Payload's collection writes are refused, so no version row
--    can be added between the version delete and the main delete,
--    in the total lock order of every write (owner → session → 207209 → rows):
--    - every lock wait capped at 5 s (55P03, nothing written);
--    - the owner row FOR SHARE (an active owner) and its live session row FOR
--      SHARE, both held until the transaction ends: a sign-out, a disablement
--      or an expiry committed first refuses; one that comes later waits;
--    - advisory lock 207209, so no product writer adds a reference meanwhile;
--    - the collection must exist; it is refused while any product row or
--      retained product version names it (those keys are ON DELETE SET NULL:
--      a delete would silently change protected rows);
--    - then the edit locks, the versions (their locale rows cascade) and the
--      main row (its locale rows cascade).
--    Deadlock rule (001): while holding 207209 it takes no lock on users or
--    users_sessions and updates neither.
--
-- What a compromised runtime can do with it: delete a collection no product or
-- retained version uses, while it presents a live session of an active owner
-- (it holds the signing key and reads session ids, so this is a check of
-- state, not of identity). It cannot delete one in use, or anything else.
--
-- Errors: fixed messages, no values: DC001 invalid input; DC002 authority
-- refused; DC005 collection not found; DC006 collection in use; DC007 state
-- unreadable; 55P03 a lock wait past the cap. Any refusal aborts the statement:
-- nothing is written.
BEGIN;

DO $guard$
DECLARE
  confirmed pg_catalog.text := pg_catalog.current_setting('djs.v3_install_database', true);
  self_grant pg_catalog.text := pg_catalog.current_setting('createrole_self_grant');
  installed pg_catalog.text;
BEGIN
  -- V3 install guard (position 8 of the profile).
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
    RAISE EXCEPTION 'V3 install: 08-040-collection-delete.sql needs the earlier files of the profile first';
  END IF;
  SELECT pg_catalog.string_agg(l.position::pg_catalog.text || ':' || l.file, ',' ORDER BY l.position) INTO installed FROM public.djs_v3_install_ledger l;
  IF installed IS DISTINCT FROM '0:00-roles.sql,1:01-session-authority.sql,2:02-001-product-editor.sql,3:03-001-create-draft.sql,4:04-002-creation-receipts.sql,5:05-010-lifecycle.sql,6:06-020-draft-move.sql,7:07-030-runtime-auth.sql' THEN
    RAISE EXCEPTION 'V3 install: 08-040-collection-delete.sql must follow exactly the earlier files of the profile (found: %)', coalesce(installed, 'none');
  END IF;
END
$guard$;

CREATE ROLE djs_runtime_collections NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO djs_runtime_collections;
-- Authority: read the owner and session rows, and lock them FOR SHARE (UPDATE on one inert column each).
GRANT SELECT (id, role, active), UPDATE (updated_at) ON public.users TO djs_runtime_collections;
GRANT SELECT (id, _parent_id, expires_at), UPDATE (_order) ON public.users_sessions TO djs_runtime_collections;
-- The delete and its eligibility.
GRANT SELECT (id), DELETE ON public.jewelry_collections TO djs_runtime_collections;
GRANT SELECT (parent_id), DELETE ON public._jewelry_collections_v TO djs_runtime_collections;
GRANT SELECT (collection_id) ON public.jewelry_products TO djs_runtime_collections;
GRANT SELECT (version_collection_id) ON public._jewelry_products_v TO djs_runtime_collections;
GRANT SELECT (id), DELETE ON public.payload_locked_documents TO djs_runtime_collections;
GRANT SELECT (parent_id, path, jewelry_collections_id) ON public.payload_locked_documents_rels TO djs_runtime_collections;

CREATE FUNCTION public.djs_collection_delete(p_owner pg_catalog.int4, p_session pg_catalog.text, p_collection pg_catalog.int4) RETURNS pg_catalog.int4
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_owner IS NULL OR p_owner <= 0 OR p_collection IS NULL OR p_collection <= 0 OR p_session IS NULL
     OR p_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'collection-delete-input-invalid' USING ERRCODE = 'DC001';
  END IF;
  PERFORM 1 FROM public.users AS u WHERE u.id = p_owner AND u.role = 'owner' AND u.active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'collection-delete-authority-refused' USING ERRCODE = 'DC002';
  END IF;
  PERFORM 1 FROM public.users_sessions AS s WHERE s._parent_id = p_owner AND s.id = p_session AND s.expires_at > pg_catalog.clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'collection-delete-authority-refused' USING ERRCODE = 'DC002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(207209);
  IF NOT EXISTS (SELECT 1 FROM public.jewelry_collections AS c WHERE c.id = p_collection) THEN
    RAISE EXCEPTION 'collection-not-found' USING ERRCODE = 'DC005';
  END IF;
  IF EXISTS (SELECT 1 FROM public.jewelry_products AS p WHERE p.collection_id = p_collection)
     OR EXISTS (SELECT 1 FROM public._jewelry_products_v AS v WHERE v.version_collection_id = p_collection) THEN
    RAISE EXCEPTION 'collection-in-use' USING ERRCODE = 'DC006';
  END IF;
  -- Payload's checkDocumentLockStatus: the lock documents whose `document` relation names this collection (their
  -- relation rows cascade).
  DELETE FROM public.payload_locked_documents AS l WHERE l.id IN (
    SELECT r.parent_id FROM public.payload_locked_documents_rels AS r WHERE r.path = 'document' AND r.jewelry_collections_id = p_collection);
  DELETE FROM public._jewelry_collections_v AS v WHERE v.parent_id = p_collection;
  DELETE FROM public.jewelry_collections AS c WHERE c.id = p_collection;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'collection-state-unreadable' USING ERRCODE = 'DC007';
  END IF;
  RETURN p_collection;
END
$fn$;

-- V2's runtime authority hold (in V3, file 01's djs_runtime_authority_hold): the owner and session authority of the
-- Manager's in-process writes (collection create and update, gold quotes, calculated-price drafts, overlap reviews,
-- basis acknowledgements and approvals). The runtime cannot lock those rows itself: a row lock needs UPDATE, and it
-- has no write on users or users_sessions. This definer takes the active owner and its live session FOR SHARE, held
-- until the CALLER's transaction ends, so a revocation (sign-out, disablement, demotion, expiry on database time) that
-- committed first refuses the write, and one that comes later waits for it to commit. Call it first in the
-- transaction, before 207209 (the 001 deadlock rule). Owned by djs_runtime_collections, which holds exactly these lock
-- privileges for the delete, plus the fence's (below).
--
-- The write fence: the Manager's in-process writes are fenced like the writer's. The caller passes the Manager's
-- EXTERNAL generation (DJS_V205_GENERATION_FILE, the same file the issuer and the writer read); the fence (000) must be
-- open at exactly that generation, locked FOR SHARE first, in the total lock order fence → owner → session. A restored
-- database (older generation, its fence possibly open) or a closed fence refuses every in-process write, and
-- djs_grant_fence_close() waits for those in flight (drain). Every Manager write transaction calls it first: collection
-- create, update and delete, the photo record, the store currency and the five pricing writes. Refusals: DC001 invalid
-- input, DC002 authority refused, DC008 fenced.


-- The pricing lock function (without it, the calculated-price draft, overlap review, below-basis acknowledgement and
-- approval answer 500 under the staged runtime): the row locks of those Manager writes. Each locks the product row (FOR
-- KEY SHARE: the draft and the reviews; FOR SHARE: the approval, so a publication, hide or price edit waits) and, for
-- the draft and the approval, then the store-currency row FOR SHARE. The runtime cannot take them itself: a row lock
-- needs UPDATE, and it writes no product or store-currency row (030's verifier). This definer takes them, held until
-- the CALLER's transaction ends, in the services' own order (after the authority hold, before the quote and the draft
-- rows). It reads nothing and returns whether the product exists: false locks nothing else. Owned by
-- djs_runtime_collections, which holds UPDATE on one inert column of each of the two tables for these locks only (no
-- function updates them).
CREATE FUNCTION public.djs_runtime_pricing_hold(p_product pg_catalog.int4, p_share pg_catalog.bool, p_store pg_catalog.bool) RETURNS pg_catalog.bool
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE cap pg_catalog.interval := pg_catalog.current_setting('lock_timeout')::pg_catalog.interval;
BEGIN
  IF cap = interval '0' OR cap > interval '5 seconds' THEN
    PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  END IF;
  IF p_product IS NULL OR p_product <= 0 OR p_share IS NULL OR p_store IS NULL THEN
    RAISE EXCEPTION 'runtime-pricing-hold-input-invalid' USING ERRCODE = 'DC001';
  END IF;
  IF p_share THEN
    PERFORM 1 FROM public.jewelry_products AS p WHERE p.id = p_product FOR SHARE;
  ELSE
    PERFORM 1 FROM public.jewelry_products AS p WHERE p.id = p_product FOR KEY SHARE;
  END IF;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF p_store THEN
    PERFORM 1 FROM public.store_currency AS s WHERE s.id = 1 FOR SHARE;
  END IF;
  RETURN true;
END
$fn$;

-- The fence (V2's grant authority, 000; required: this GRANT fails without it): read and lock FOR SHARE (UPDATE on its
-- inert column, as the grant owners').
-- The pricing hold's rows: read their key and lock them FOR KEY SHARE / FOR SHARE (UPDATE on one inert column each).
GRANT SELECT (id), UPDATE (updated_at) ON public.jewelry_products TO djs_runtime_collections;
GRANT SELECT (id), UPDATE (updated_at) ON public.store_currency TO djs_runtime_collections;
REVOKE ALL ON FUNCTION public.djs_collection_delete(integer, text, integer),
  public.djs_runtime_pricing_hold(integer, boolean, boolean) FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO djs_runtime_collections;
ALTER FUNCTION public.djs_collection_delete(integer, text, integer) OWNER TO djs_runtime_collections;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_collections;
GRANT CREATE ON SCHEMA public TO djs_runtime_collections;
ALTER FUNCTION public.djs_runtime_pricing_hold(integer, boolean, boolean) OWNER TO djs_runtime_collections;
REVOKE CREATE ON SCHEMA public FROM djs_runtime_collections;
GRANT EXECUTE ON FUNCTION public.djs_collection_delete(integer, text, integer),
  public.djs_runtime_pricing_hold(integer, boolean, boolean) TO djs_v3_manager;
INSERT INTO public.djs_v3_install_ledger (position, file) VALUES (8, '08-040-collection-delete.sql');
COMMIT;
