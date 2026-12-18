import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE "jewelry_products", "_jewelry_products_v" IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL AND (price_minor <= 0 OR price_minor <> trunc(price_minor) OR price_minor > 9007199254740991 OR currency IS DISTINCT FROM 'EUR'))
      OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL AND (version_price_minor <= 0 OR version_price_minor <> trunc(version_price_minor) OR version_price_minor > 9007199254740991 OR version_currency IS DISTINCT FROM 'EUR')) THEN
      RAISE EXCEPTION 'V2-07 preflight: invalid priced snapshot';
    END IF;
  END $$;
   CREATE TYPE "public"."enum_store_currency_currency" AS ENUM('EUR', 'USD', 'AED', 'DZD');
  ALTER TYPE "public"."enum_jewelry_products_currency" ADD VALUE 'USD';
  ALTER TYPE "public"."enum_jewelry_products_currency" ADD VALUE 'AED';
  ALTER TYPE "public"."enum_jewelry_products_currency" ADD VALUE 'DZD';
  ALTER TYPE "public"."enum__jewelry_products_v_version_currency" ADD VALUE 'USD';
  ALTER TYPE "public"."enum__jewelry_products_v_version_currency" ADD VALUE 'AED';
  ALTER TYPE "public"."enum__jewelry_products_v_version_currency" ADD VALUE 'DZD';
  CREATE TABLE "store_currency" (
    "id" serial PRIMARY KEY NOT NULL,
    "currency" "enum_store_currency_currency" DEFAULT 'EUR' NOT NULL,
    "updated_at" timestamp(3) with time zone,
    "created_at" timestamp(3) with time zone
  );
  ALTER TABLE store_currency ADD CONSTRAINT store_currency_singleton CHECK (id = 1);
  INSERT INTO store_currency (id, currency) VALUES (1, 'EUR');
  SELECT setval(pg_get_serial_sequence('store_currency', 'id'), 1, true);
  CREATE FUNCTION djs_currency_lock() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'currency writes require read committed' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
    END IF;
    IF current_setting('lock_timeout')::interval = interval '0' OR current_setting('lock_timeout')::interval > interval '5 seconds' THEN
      PERFORM set_config('lock_timeout', '5s', true);
    END IF;
    PERFORM pg_advisory_xact_lock(207209);
    RETURN NULL;
  END $$;
  CREATE FUNCTION djs_currency_setting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'currency setting cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard'; END IF;
    IF TG_OP = 'UPDATE' AND NEW.currency IS DISTINCT FROM OLD.currency AND
      (EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL) OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL)) THEN
      RAISE EXCEPTION 'priced records exist' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
    END IF;
    RETURN NEW;
  END $$;
  CREATE FUNCTION djs_currency_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE setting text; amount numeric; code text;
  BEGIN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    SELECT currency::text INTO STRICT setting FROM public.store_currency WHERE id = 1;
    IF TG_TABLE_NAME = 'jewelry_products' THEN amount := NEW.price_minor; code := NEW.currency::text;
    ELSE amount := NEW.version_price_minor; code := NEW.version_currency::text; END IF;
    IF amount IS NOT NULL AND (amount <= 0 OR amount <> trunc(amount) OR amount > 9007199254740991 OR code IS NULL OR code <> setting) THEN
      RAISE EXCEPTION 'invalid price snapshot' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER djs_currency_lock_global BEFORE INSERT OR UPDATE OR DELETE ON store_currency FOR EACH STATEMENT EXECUTE FUNCTION djs_currency_lock();
  CREATE TRIGGER djs_currency_lock_product BEFORE INSERT OR UPDATE OR DELETE ON jewelry_products FOR EACH STATEMENT EXECUTE FUNCTION djs_currency_lock();
  CREATE TRIGGER djs_currency_lock_version BEFORE INSERT OR UPDATE OR DELETE ON _jewelry_products_v FOR EACH STATEMENT EXECUTE FUNCTION djs_currency_lock();
  CREATE TRIGGER djs_currency_guard_global BEFORE INSERT OR UPDATE OR DELETE ON store_currency FOR EACH ROW EXECUTE FUNCTION djs_currency_setting_guard();
  CREATE TRIGGER djs_currency_guard_product BEFORE INSERT OR UPDATE OR DELETE ON jewelry_products FOR EACH ROW EXECUTE FUNCTION djs_currency_price_guard();
  CREATE TRIGGER djs_currency_guard_version BEFORE INSERT OR UPDATE OR DELETE ON _jewelry_products_v FOR EACH ROW EXECUTE FUNCTION djs_currency_price_guard();
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE store_currency, jewelry_products, _jewelry_products_v IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.store_currency WHERE currency::text <> 'EUR') OR
       EXISTS (SELECT 1 FROM public.jewelry_products WHERE currency::text <> 'EUR') OR
       EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_currency::text <> 'EUR') THEN
      RAISE EXCEPTION 'V2-07 rollback refused: non-EUR configuration or snapshot';
    END IF;
  END $$;
  DROP TRIGGER djs_currency_lock_global ON store_currency;
  DROP TRIGGER djs_currency_lock_product ON jewelry_products;
  DROP TRIGGER djs_currency_lock_version ON _jewelry_products_v;
  DROP TRIGGER djs_currency_guard_global ON store_currency;
  DROP TRIGGER djs_currency_guard_product ON jewelry_products;
  DROP TRIGGER djs_currency_guard_version ON _jewelry_products_v;
  DROP FUNCTION djs_currency_lock();
  DROP FUNCTION djs_currency_setting_guard();
  DROP FUNCTION djs_currency_price_guard();
   DROP TABLE "store_currency";
  ALTER TABLE "jewelry_products" ALTER COLUMN "currency" SET DATA TYPE text;
  ALTER TABLE "jewelry_products" ALTER COLUMN "currency" SET DEFAULT 'EUR'::text;
  DROP TYPE "public"."enum_jewelry_products_currency";
  CREATE TYPE "public"."enum_jewelry_products_currency" AS ENUM('EUR');
  ALTER TABLE "jewelry_products" ALTER COLUMN "currency" SET DEFAULT 'EUR'::"public"."enum_jewelry_products_currency";
  ALTER TABLE "jewelry_products" ALTER COLUMN "currency" SET DATA TYPE "public"."enum_jewelry_products_currency" USING "currency"::"public"."enum_jewelry_products_currency";
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_currency" SET DATA TYPE text;
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_currency" SET DEFAULT 'EUR'::text;
  DROP TYPE "public"."enum__jewelry_products_v_version_currency";
  CREATE TYPE "public"."enum__jewelry_products_v_version_currency" AS ENUM('EUR');
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_currency" SET DEFAULT 'EUR'::"public"."enum__jewelry_products_v_version_currency";
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_currency" SET DATA TYPE "public"."enum__jewelry_products_v_version_currency" USING "version_currency"::"public"."enum__jewelry_products_v_version_currency";
  DROP TYPE "public"."enum_store_currency_currency";`)
}
