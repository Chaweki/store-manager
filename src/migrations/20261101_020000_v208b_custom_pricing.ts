import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    LOCK TABLE store_currency, jewelry_products, _jewelry_products_v IN ACCESS EXCLUSIVE MODE;
    CREATE TYPE enum_jewelry_products_pricing_method AS ENUM ('fixed', 'custom');
    CREATE TYPE enum__jewelry_products_v_version_pricing_method AS ENUM ('fixed', 'custom');
    ALTER TABLE jewelry_products ADD COLUMN pricing_method enum_jewelry_products_pricing_method DEFAULT 'fixed',
      ADD COLUMN custom_price_minor numeric, ADD COLUMN custom_price_reason varchar;
    ALTER TABLE _jewelry_products_v ADD COLUMN version_pricing_method enum__jewelry_products_v_version_pricing_method DEFAULT 'fixed',
      ADD COLUMN version_custom_price_minor numeric, ADD COLUMN version_custom_price_reason varchar;
    CREATE OR REPLACE FUNCTION djs_currency_setting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'currency setting cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard'; END IF;
      IF TG_OP = 'UPDATE' AND NEW.currency IS DISTINCT FROM OLD.currency AND
        (EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL OR custom_price_minor IS NOT NULL) OR
         EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL OR version_custom_price_minor IS NOT NULL)) THEN
        RAISE EXCEPTION 'priced records exist' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION djs_currency_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE setting text; amount numeric; custom numeric; code text;
    BEGIN
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      SELECT currency::text INTO STRICT setting FROM public.store_currency WHERE id = 1;
      IF TG_TABLE_NAME = 'jewelry_products' THEN amount := NEW.price_minor; custom := NEW.custom_price_minor; code := NEW.currency::text;
      ELSE amount := NEW.version_price_minor; custom := NEW.version_custom_price_minor; code := NEW.version_currency::text; END IF;
      IF (amount IS NOT NULL AND (amount <= 0 OR amount <> trunc(amount) OR amount > 9007199254740991)) OR
         (custom IS NOT NULL AND (custom <= 0 OR custom <> trunc(custom) OR custom > 9007199254740991)) OR
         ((amount IS NOT NULL OR custom IS NOT NULL) AND (code IS NULL OR code <> setting)) THEN
        RAISE EXCEPTION 'invalid price snapshot' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
      END IF;
      RETURN NEW;
    END $$;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    LOCK TABLE store_currency, jewelry_products, _jewelry_products_v IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM jewelry_products WHERE pricing_method = 'custom' OR custom_price_minor IS NOT NULL OR custom_price_reason IS NOT NULL AND custom_price_reason <> '') OR
         EXISTS (SELECT 1 FROM _jewelry_products_v WHERE version_pricing_method = 'custom' OR version_custom_price_minor IS NOT NULL OR version_custom_price_reason IS NOT NULL AND version_custom_price_reason <> '') THEN
        RAISE EXCEPTION 'V2-08B rollback refused: custom financial history exists';
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION djs_currency_setting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'currency setting cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard'; END IF;
      IF TG_OP = 'UPDATE' AND NEW.currency IS DISTINCT FROM OLD.currency AND
        (EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL) OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL)) THEN
        RAISE EXCEPTION 'priced records exist' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
      END IF;
      RETURN NEW;
    END $$;
    CREATE OR REPLACE FUNCTION djs_currency_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
    ALTER TABLE jewelry_products DROP COLUMN pricing_method, DROP COLUMN custom_price_minor, DROP COLUMN custom_price_reason;
    ALTER TABLE _jewelry_products_v DROP COLUMN version_pricing_method, DROP COLUMN version_custom_price_minor, DROP COLUMN version_custom_price_reason;
    DROP TYPE enum_jewelry_products_pricing_method;
    DROP TYPE enum__jewelry_products_v_version_pricing_method;
  `)
}
