// Product revisions and operation receipts.
//
// One reversible migration with a revision and its trigger, and the receipts
// table. Expand, backfill and verify run in this one transaction (the
// migration runner runs each migration in its own); `down` reverses it and
// keeps every product, version and media row.
//
// 1. Revisions: `djs_product_revisions`, one row per product id. The guard
//    never locks or writes the product's main row: a revision column there
//    would need UPDATE on the main row (a grant), would fire the store-currency,
//    custom-price and calculated-price row triggers on every advance, and
//    would break the draft save's "no main row written". (A plain UPDATE of a
//    non-key column takes FOR NO KEY UPDATE, which does not conflict with the
//    KEY SHARE that /admin edit-lock and media inserts take; Payload's upsert,
//    which sets `id`, takes FOR UPDATE, which does.) The integer starts at 1
//    (the deterministic backfill) and only ever grows by one per statement. A
//    deleted product's row stays as a tombstone, so an id re-inserted by direct
//    SQL continues from it and never repeats an earlier revision.
//    The opaque token the guard gives out is `<epoch>.<revision>`: the epoch is
//    a random 128-bit hex value made by each `up` (`djs_revision_epoch`, one
//    row). After a rollback and a new migration the integers restart at 1, but
//    the epoch differs, so no token issued before can ever match again.
// 2. Every product-state write advances it, whoever writes: Payload, /admin,
//    REST, the native writer, calculated-price activation, direct SQL. AFTER
//    statement triggers with transition tables on the six product-state
//    tables (main row, its locales and images, versions, their locales and
//    images) upsert +1 for each product the statement touched. They run with
//    the owner's rights, so a writer needs no privilege on the revision table
//    (the security-proof role `djs_proof_manager`, database/v205-local-proof,
//    inserts versions without UPDATE on the main row).
//    `jewelry_scenes_rels` is not product state: it is the scene's
//    `orderedProducts`, read-only in /admin (Scenes.ts) and rewritten from the
//    published products by every product write that names the scene; counting
//    it would advance every other product of the scene on each save.
// 3. Serialization: the revision a guard checks under advisory lock 207209
//    stays current until it commits only if every product-state statement
//    takes 207209 before writing. The store-currency migration's statement
//    triggers (20261031_121919) take it on the main row and versions; BEFORE
//    statement triggers here take it on the four other tables, and before
//    TRUNCATE on all six, with the same rules (`djs_currency_lock`): READ
//    COMMITTED only, lock waits capped at 5 s.
// 4. Receipts: `djs_product_operation_receipts`, the record of a
//    committed native mutation. Minimal metadata only: owner, operation id,
//    kind, product id, request fingerprint, the outcome (revision token, draft
//    updatedAt, deleted) and `committed_at`, which is the writing
//    transaction's start time (`now()`), not its commit time. No request body.
//    Primary key (owner_id, operation_id). No foreign key: a receipt outlives
//    its product and its owner row, and never cascades. "Immutable" covers
//    UPDATE only: the owner role can still DELETE or TRUNCATE receipts (an
//    operator's reconciliation, never runtime code). Retention is
//    provisional: indefinite until a privacy and retention policy is set,
//    which hosted use needs first.
//
// Lock order. Both steps lock the six product tables in writer order (main
// row, locales, images, versions, version locales, version images).
// - `up` takes no 207209: before its tables exist no guarded writer can be in
//   flight, and its table locks alone stop every product write while it runs.
// - `down` takes 207209 first, as every native and Payload product writer
//   does, then the table locks, then the new tables. A guarded writer past
//   `begin` holds 207209 and reads the receipts, revisions and epoch, so
//   without 207209 `down` could take the product tables, wait for those reads
//   to end, and leave the writer waiting for a product table (40P01). Only a
//   raw-SQL writer that skips 207209 can still meet `down`, and PostgreSQL
//   detects that deadlock.
//
// Privileges: tables and functions are owned by the migrating role, and ALL
// is revoked from PUBLIC; no runtime role is granted anything. A runtime that
// is not the owner therefore cannot read revisions or write receipts until a
// database profile grants it (database/v3/profile/02-001-product-editor.sql);
// nothing is granted here.
//
// Not in Payload's schema: no drizzle snapshot (.json) is written, so the
// next `migrate:create` keeps diffing from the previous snapshot and never
// proposes dropping these tables.
import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE public.jewelry_products IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.jewelry_products_locales IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.jewelry_products_images IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v_locales IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v_version_images IN SHARE ROW EXCLUSIVE MODE;

  -- Expand.
  CREATE TABLE public.djs_product_revisions (
    product_id integer PRIMARY KEY CHECK (product_id > 0),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1)
  );
  -- One row: this installation's revision epoch, new at every up.
  CREATE TABLE public.djs_revision_epoch (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    epoch text NOT NULL CHECK (epoch ~ '^[0-9a-f]{32}$')
  );
  INSERT INTO public.djs_revision_epoch (epoch)
  SELECT pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, 'UTF8')), 'hex'), 1, 32);
  CREATE TABLE public.djs_product_operation_receipts (
    owner_id integer NOT NULL CHECK (owner_id > 0),
    operation_id uuid NOT NULL,
    operation_kind text NOT NULL CHECK (operation_kind ~ '^[a-z]+(-[a-z]+)*$' AND length(operation_kind) <= 32),
    product_id integer NOT NULL CHECK (product_id > 0),
    request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[a-z0-9]+(:[a-z0-9]+)*:[0-9a-f]{64}$' AND length(request_fingerprint) <= 128),
    result_revision text CHECK (result_revision ~ '^[0-9a-f]{32}[.][1-9][0-9]{0,18}$'),
    result_updated_at timestamptz(3),
    product_deleted boolean NOT NULL,
    committed_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT djs_product_operation_receipts_pkey PRIMARY KEY (owner_id, operation_id),
    CONSTRAINT djs_product_operation_receipts_outcome CHECK (product_deleted = (result_revision IS NULL))
  );
  REVOKE ALL ON public.djs_product_revisions, public.djs_revision_epoch, public.djs_product_operation_receipts FROM PUBLIC;

  -- Backfill: every current product at revision 1.
  INSERT INTO public.djs_product_revisions (product_id, revision) SELECT id, 1 FROM public.jewelry_products ORDER BY id;

  -- Integrity: +1 per write, never down, never removed (a tombstone stays).
  CREATE FUNCTION public.djs_product_revision_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.product_id = OLD.product_id AND NEW.revision = OLD.revision + 1 THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a product revision only advances' USING ERRCODE = '23514', CONSTRAINT = 'djs_product_revision_guard';
  END $fn$;
  CREATE TRIGGER djs_product_revision_guard BEFORE UPDATE OR DELETE ON public.djs_product_revisions FOR EACH ROW EXECUTE FUNCTION public.djs_product_revision_guard();
  CREATE TRIGGER djs_product_revision_guard_truncate BEFORE TRUNCATE ON public.djs_product_revisions FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_guard();

  CREATE FUNCTION public.djs_product_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
  BEGIN
    RAISE EXCEPTION 'an operation receipt is immutable' USING ERRCODE = '23514', CONSTRAINT = 'djs_product_receipt_guard';
  END $fn$;
  CREATE TRIGGER djs_product_receipt_guard BEFORE UPDATE ON public.djs_product_operation_receipts FOR EACH ROW EXECUTE FUNCTION public.djs_product_receipt_guard();

  -- The epoch is fixed for the life of this migration: only down and up change it.
  CREATE FUNCTION public.djs_revision_epoch_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
  BEGIN
    RAISE EXCEPTION 'the revision epoch is fixed' USING ERRCODE = '23514', CONSTRAINT = 'djs_revision_epoch_guard';
  END $fn$;
  CREATE TRIGGER djs_revision_epoch_guard BEFORE UPDATE OR DELETE ON public.djs_revision_epoch FOR EACH ROW EXECUTE FUNCTION public.djs_revision_epoch_guard();
  CREATE TRIGGER djs_revision_epoch_guard_truncate BEFORE TRUNCATE ON public.djs_revision_epoch FOR EACH STATEMENT EXECUTE FUNCTION public.djs_revision_epoch_guard();

  -- 207209 before any product-state statement the V2-07 triggers do not cover, with V2-07's rules
  -- (djs_currency_lock): READ COMMITTED only, and lock waits capped at 5 s unless a stricter cap is set.
  CREATE FUNCTION public.djs_product_revision_lock() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
  BEGIN
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'product writes require read committed' USING ERRCODE = '23514', CONSTRAINT = 'djs_product_revision_lock';
    END IF;
    IF pg_catalog.current_setting('lock_timeout')::interval = interval '0' OR pg_catalog.current_setting('lock_timeout')::interval > interval '5 seconds' THEN
      PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(207209);
    RETURN NULL;
  END $fn$;

  -- The advance: +1 for each product the statement touched, with the owner's rights.
  CREATE FUNCTION public.djs_product_revision_from_products() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  DECLARE touched integer[];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      touched := ARRAY(SELECT n.id FROM new_rows n);
    ELSIF TG_OP = 'UPDATE' THEN
      touched := ARRAY(SELECT n.id FROM new_rows n UNION SELECT o.id FROM old_rows o);
    ELSE
      touched := ARRAY(SELECT o.id FROM old_rows o);
    END IF;
    INSERT INTO public.djs_product_revisions AS r (product_id, revision)
    SELECT DISTINCT t.id, 1 FROM pg_catalog.unnest(touched) AS t(id) WHERE t.id IS NOT NULL ORDER BY 1
    ON CONFLICT (product_id) DO UPDATE SET revision = r.revision + 1;
    RETURN NULL;
  END $fn$;
  CREATE FUNCTION public.djs_product_revision_from_product_rows() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  DECLARE touched integer[];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      touched := ARRAY(SELECT n._parent_id FROM new_rows n);
    ELSIF TG_OP = 'UPDATE' THEN
      touched := ARRAY(SELECT n._parent_id FROM new_rows n UNION SELECT o._parent_id FROM old_rows o);
    ELSE
      touched := ARRAY(SELECT o._parent_id FROM old_rows o);
    END IF;
    INSERT INTO public.djs_product_revisions AS r (product_id, revision)
    SELECT DISTINCT t.id, 1 FROM pg_catalog.unnest(touched) AS t(id) WHERE t.id IS NOT NULL ORDER BY 1
    ON CONFLICT (product_id) DO UPDATE SET revision = r.revision + 1;
    RETURN NULL;
  END $fn$;
  CREATE FUNCTION public.djs_product_revision_from_versions() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  DECLARE touched integer[];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      touched := ARRAY(SELECT n.parent_id FROM new_rows n);
    ELSIF TG_OP = 'UPDATE' THEN
      touched := ARRAY(SELECT n.parent_id FROM new_rows n UNION SELECT o.parent_id FROM old_rows o);
    ELSE
      touched := ARRAY(SELECT o.parent_id FROM old_rows o);
    END IF;
    INSERT INTO public.djs_product_revisions AS r (product_id, revision)
    SELECT DISTINCT t.id, 1 FROM pg_catalog.unnest(touched) AS t(id) WHERE t.id IS NOT NULL ORDER BY 1
    ON CONFLICT (product_id) DO UPDATE SET revision = r.revision + 1;
    RETURN NULL;
  END $fn$;
  -- A version's locale and image rows name the version; its product is the version's parent. When the version itself
  -- is being deleted (the cascade), it is no longer visible here, and the version's own trigger advanced the product.
  CREATE FUNCTION public.djs_product_revision_from_version_rows() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  DECLARE touched integer[];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      touched := ARRAY(SELECT v.parent_id FROM new_rows n JOIN public._jewelry_products_v v ON v.id = n._parent_id);
    ELSIF TG_OP = 'UPDATE' THEN
      touched := ARRAY(SELECT v.parent_id FROM new_rows n JOIN public._jewelry_products_v v ON v.id = n._parent_id
        UNION SELECT v.parent_id FROM old_rows o JOIN public._jewelry_products_v v ON v.id = o._parent_id);
    ELSE
      touched := ARRAY(SELECT v.parent_id FROM old_rows o JOIN public._jewelry_products_v v ON v.id = o._parent_id);
    END IF;
    INSERT INTO public.djs_product_revisions AS r (product_id, revision)
    SELECT DISTINCT t.id, 1 FROM pg_catalog.unnest(touched) AS t(id) WHERE t.id IS NOT NULL ORDER BY 1
    ON CONFLICT (product_id) DO UPDATE SET revision = r.revision + 1;
    RETURN NULL;
  END $fn$;
  -- TRUNCATE names no rows: every product advances.
  CREATE FUNCTION public.djs_product_revision_truncated() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  BEGIN
    UPDATE public.djs_product_revisions SET revision = revision + 1;
    RETURN NULL;
  END $fn$;

  CREATE TRIGGER djs_revision_lock_truncate BEFORE TRUNCATE ON public.jewelry_products FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();
  CREATE TRIGGER djs_revision_lock_truncate BEFORE TRUNCATE ON public._jewelry_products_v FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();
  CREATE TRIGGER djs_revision_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.jewelry_products_locales FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();
  CREATE TRIGGER djs_revision_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.jewelry_products_images FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();
  CREATE TRIGGER djs_revision_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public._jewelry_products_v_locales FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();
  CREATE TRIGGER djs_revision_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public._jewelry_products_v_version_images FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_lock();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public.jewelry_products REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_products();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public.jewelry_products REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_products();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public.jewelry_products REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_products();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public.jewelry_products FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public.jewelry_products_locales REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public.jewelry_products_locales REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public.jewelry_products_locales REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public.jewelry_products_locales FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public.jewelry_products_images REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public.jewelry_products_images REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public.jewelry_products_images REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_product_rows();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public.jewelry_products_images FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public._jewelry_products_v REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_versions();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public._jewelry_products_v REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_versions();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public._jewelry_products_v REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_versions();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public._jewelry_products_v FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public._jewelry_products_v_locales REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public._jewelry_products_v_locales REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public._jewelry_products_v_locales REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public._jewelry_products_v_locales FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  CREATE TRIGGER djs_revision_insert AFTER INSERT ON public._jewelry_products_v_version_images REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_update AFTER UPDATE ON public._jewelry_products_v_version_images REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_delete AFTER DELETE ON public._jewelry_products_v_version_images REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_from_version_rows();
  CREATE TRIGGER djs_revision_truncate AFTER TRUNCATE ON public._jewelry_products_v_version_images FOR EACH STATEMENT EXECUTE FUNCTION public.djs_product_revision_truncated();

  -- Trigger functions are invoked by PostgreSQL, never called; nobody but the owner may execute them.
  REVOKE ALL ON FUNCTION public.djs_product_revision_guard(), public.djs_product_receipt_guard(), public.djs_revision_epoch_guard(), public.djs_product_revision_lock(),
    public.djs_product_revision_from_products(), public.djs_product_revision_from_product_rows(), public.djs_product_revision_from_versions(),
    public.djs_product_revision_from_version_rows(), public.djs_product_revision_truncated() FROM PUBLIC;

  -- Verify.
  DO $verify$
  BEGIN
    IF (SELECT count(*) FROM public.jewelry_products) <> (SELECT count(*) FROM public.djs_product_revisions)
       OR EXISTS (SELECT 1 FROM public.jewelry_products p WHERE NOT EXISTS (SELECT 1 FROM public.djs_product_revisions r WHERE r.product_id = p.id AND r.revision = 1)) THEN
      RAISE EXCEPTION 'NAPI-09C backfill: every product needs revision 1';
    END IF;
    IF (SELECT count(*) FROM public.djs_revision_epoch) <> 1 THEN
      RAISE EXCEPTION 'NAPI-09C: exactly one revision epoch is required';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('djs_product_revision_guard', 'djs_product_receipt_guard', 'djs_revision_epoch_guard', 'djs_product_revision_lock', 'djs_product_revision_from_products',
        'djs_product_revision_from_product_rows', 'djs_product_revision_from_versions', 'djs_product_revision_from_version_rows', 'djs_product_revision_truncated')
        AND pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')) THEN
      RAISE EXCEPTION 'NAPI-09C: a revision function is executable by PUBLIC';
    END IF;
    IF pg_catalog.has_table_privilege('public', 'public.djs_product_revisions', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
       OR pg_catalog.has_table_privilege('public', 'public.djs_revision_epoch', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
       OR pg_catalog.has_table_privilege('public', 'public.djs_product_operation_receipts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
      RAISE EXCEPTION 'NAPI-09C: PUBLIC holds a privilege on a revision, epoch or receipt table';
    END IF;
  END $verify$;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  -- 207209 first, as every native and Payload product writer; then the product tables in writer order, then the
  -- tables a guarded writer reads in begin and writes in complete (see the header).
  SELECT pg_catalog.pg_advisory_xact_lock(207209);
  LOCK TABLE public.jewelry_products IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.jewelry_products_locales IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.jewelry_products_images IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v_locales IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public._jewelry_products_v_version_images IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.djs_product_revisions, public.djs_revision_epoch, public.djs_product_operation_receipts IN ACCESS EXCLUSIVE MODE;
  -- TC-05: a schema rollback must not erase receipts needed to reconcile outstanding operations.
  DO $guard$
  BEGIN
    IF EXISTS (SELECT 1 FROM public.djs_product_operation_receipts) THEN
      RAISE EXCEPTION 'NAPI-09C rollback refused: operation receipts exist; reconcile and archive them first';
    END IF;
  END $guard$;
  DROP TRIGGER djs_revision_lock_truncate ON public.jewelry_products;
  DROP TRIGGER djs_revision_lock_truncate ON public._jewelry_products_v;
  DROP TRIGGER djs_revision_lock ON public.jewelry_products_locales;
  DROP TRIGGER djs_revision_lock ON public.jewelry_products_images;
  DROP TRIGGER djs_revision_lock ON public._jewelry_products_v_locales;
  DROP TRIGGER djs_revision_lock ON public._jewelry_products_v_version_images;
  DROP TRIGGER djs_revision_insert ON public.jewelry_products;
  DROP TRIGGER djs_revision_update ON public.jewelry_products;
  DROP TRIGGER djs_revision_delete ON public.jewelry_products;
  DROP TRIGGER djs_revision_truncate ON public.jewelry_products;
  DROP TRIGGER djs_revision_insert ON public.jewelry_products_locales;
  DROP TRIGGER djs_revision_update ON public.jewelry_products_locales;
  DROP TRIGGER djs_revision_delete ON public.jewelry_products_locales;
  DROP TRIGGER djs_revision_truncate ON public.jewelry_products_locales;
  DROP TRIGGER djs_revision_insert ON public.jewelry_products_images;
  DROP TRIGGER djs_revision_update ON public.jewelry_products_images;
  DROP TRIGGER djs_revision_delete ON public.jewelry_products_images;
  DROP TRIGGER djs_revision_truncate ON public.jewelry_products_images;
  DROP TRIGGER djs_revision_insert ON public._jewelry_products_v;
  DROP TRIGGER djs_revision_update ON public._jewelry_products_v;
  DROP TRIGGER djs_revision_delete ON public._jewelry_products_v;
  DROP TRIGGER djs_revision_truncate ON public._jewelry_products_v;
  DROP TRIGGER djs_revision_insert ON public._jewelry_products_v_locales;
  DROP TRIGGER djs_revision_update ON public._jewelry_products_v_locales;
  DROP TRIGGER djs_revision_delete ON public._jewelry_products_v_locales;
  DROP TRIGGER djs_revision_truncate ON public._jewelry_products_v_locales;
  DROP TRIGGER djs_revision_insert ON public._jewelry_products_v_version_images;
  DROP TRIGGER djs_revision_update ON public._jewelry_products_v_version_images;
  DROP TRIGGER djs_revision_delete ON public._jewelry_products_v_version_images;
  DROP TRIGGER djs_revision_truncate ON public._jewelry_products_v_version_images;
  DROP TABLE public.djs_product_operation_receipts;
  DROP TABLE public.djs_revision_epoch;
  DROP TABLE public.djs_product_revisions;
  DROP FUNCTION public.djs_product_revision_guard();
  DROP FUNCTION public.djs_product_receipt_guard();
  DROP FUNCTION public.djs_revision_epoch_guard();
  DROP FUNCTION public.djs_product_revision_lock();
  DROP FUNCTION public.djs_product_revision_from_products();
  DROP FUNCTION public.djs_product_revision_from_product_rows();
  DROP FUNCTION public.djs_product_revision_from_versions();
  DROP FUNCTION public.djs_product_revision_from_version_rows();
  DROP FUNCTION public.djs_product_revision_truncated();
  `)
}
