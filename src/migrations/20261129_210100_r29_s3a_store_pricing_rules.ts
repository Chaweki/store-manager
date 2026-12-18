// The store pricing rules: one append-only revision chain for the store, read by the multi-currency pricing engine.
//
// What it creates, and nothing else:
// - the table `store_pricing_rule_revisions`: a revision number, the increments `{currency: k}` it names, its author
//   and DB-owned time, and the chain (`supersedes_id`, `superseded_at`). Exactly one revision is active, once any
//   exists. One deployment holds one store, so the table has no store column;
// - its append-only guards, the gold quotes' pattern: no DELETE or TRUNCATE, DB-owned times, supersession once and only
//   inside the successor's transaction, whole-row immutability.
//
// The increments, enforced by the table's CHECK (the stored form, whoever writes):
// - a JSON object whose keys are registry currencies (`REGISTRY_CURRENCY_CODES`, `src/domain/currency-registry.ts`,
//   equal to the store-currency enum `enum_store_currency_currency`), each at most once;
// - each value a JSON integer `k` from 1 to 10^(e + 4) minor units (`maxIncrementFor`, `src/domain/pricing-bounds-v2.ts`;
//   e = 2 for the four currencies, so 1 000 000), written without a fraction or a sign (« 1.0 » is refused);
// - a currency the revision does not name has k = 1; `{}` names none (every k = 1).
// The CHECK carries the rule rather than the guard, so the stored form is declared once, on the table, and reported
// with its constraint name.
//
// What it does not do:
// - no GRANT, REVOKE, ALTER DEFAULT PRIVILEGES or OWNER TO: the database owner owns every object; a fresh database/v3
//   install gives the Manager SELECT through `00-roles.sql` (GRANT SELECT ON ALL TABLES) and nothing else; no login can
//   write the table;
// - no revision is seeded: with none recorded, every currency has k = 1 (rounding to the minor unit);
// - no existing table changes; the store settings table is untouched.
//
// Every function states `SET search_path = pg_catalog, pg_temp` and qualifies every relation with `public.`.
// `down` refuses while any revision exists. Not in Payload's schema: no drizzle snapshot (.json) is written.
import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TABLE public.store_pricing_rule_revisions (
    id serial PRIMARY KEY NOT NULL,
    revision integer NOT NULL,
    increments jsonb NOT NULL,
    supersedes_id integer,
    superseded_at timestamp(3) with time zone,
    created_by_id integer NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_pricing_rule_revisions_supersedes_id_fk FOREIGN KEY (supersedes_id) REFERENCES public.store_pricing_rule_revisions (id) ON DELETE RESTRICT,
    CONSTRAINT store_pricing_rule_revisions_created_by_id_users_id_fk FOREIGN KEY (created_by_id) REFERENCES public.users (id) ON DELETE RESTRICT,
    CONSTRAINT store_pricing_rule_revisions_revision_check CHECK (revision >= 1),
    CONSTRAINT store_pricing_rule_revisions_chain_check CHECK ((revision = 1) = (supersedes_id IS NULL)),
    -- CASE fixes the evaluation order: the key test before the value reads, the pattern before the cast.
    CONSTRAINT store_pricing_rule_revisions_increments_check CHECK (CASE WHEN jsonb_typeof(increments) = 'object' THEN
      increments - ARRAY['AED', 'DZD', 'EUR', 'USD'] = '{}'::jsonb
      AND CASE WHEN NOT increments ? 'AED' THEN true
        WHEN jsonb_typeof(increments -> 'AED') = 'number' AND (increments ->> 'AED') ~ '^[1-9][0-9]{0,6}$' THEN (increments ->> 'AED')::numeric <= 1000000 ELSE false END
      AND CASE WHEN NOT increments ? 'DZD' THEN true
        WHEN jsonb_typeof(increments -> 'DZD') = 'number' AND (increments ->> 'DZD') ~ '^[1-9][0-9]{0,6}$' THEN (increments ->> 'DZD')::numeric <= 1000000 ELSE false END
      AND CASE WHEN NOT increments ? 'EUR' THEN true
        WHEN jsonb_typeof(increments -> 'EUR') = 'number' AND (increments ->> 'EUR') ~ '^[1-9][0-9]{0,6}$' THEN (increments ->> 'EUR')::numeric <= 1000000 ELSE false END
      AND CASE WHEN NOT increments ? 'USD' THEN true
        WHEN jsonb_typeof(increments -> 'USD') = 'number' AND (increments ->> 'USD') ~ '^[1-9][0-9]{0,6}$' THEN (increments ->> 'USD')::numeric <= 1000000 ELSE false END
    ELSE false END)
  );
  -- At most one active revision for the store: a unique index over a constant.
  CREATE UNIQUE INDEX store_pricing_rule_revisions_one_active ON public.store_pricing_rule_revisions ((true)) WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX store_pricing_rule_revisions_revision ON public.store_pricing_rule_revisions (revision);
  CREATE UNIQUE INDEX store_pricing_rule_revisions_supersedes_once ON public.store_pricing_rule_revisions (supersedes_id) WHERE supersedes_id IS NOT NULL;
  CREATE INDEX store_pricing_rule_revisions_created_by_idx ON public.store_pricing_rule_revisions USING btree (created_by_id);

  CREATE FUNCTION public.djs_store_pricing_rules_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  DECLARE
    previous record;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'store pricing rules cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new store pricing rules revision must be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
      END IF;
      NEW.created_at := instant;
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.store_pricing_rule_revisions;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first revision reports the same error.
          RAISE EXCEPTION 'the store already has pricing rules' USING ERRCODE = '23505', CONSTRAINT = 'djs_store_pricing_rules_first';
        END IF;
      ELSE
        SELECT s.revision, s.superseded_at, s.created_at INTO previous FROM public.store_pricing_rule_revisions s WHERE s.id = NEW.supersedes_id;
        IF NOT FOUND OR NEW.revision <> previous.revision + 1
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a replacement must supersede the active store pricing rules in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the active revision, once. Whole-row comparison.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' THEN
      RAISE EXCEPTION 'store pricing rules are immutable; only superseding the active revision is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
    END IF;
    NEW.superseded_at := instant;
    RETURN NEW;
  END $$;
  CREATE FUNCTION public.djs_store_pricing_rules_successor_check() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  BEGIN
    IF NEW.superseded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.store_pricing_rule_revisions s WHERE s.supersedes_id = NEW.id) THEN
      RAISE EXCEPTION 'superseded store pricing rules need their replacement in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
    END IF;
    RETURN NULL;
  END $$;
  CREATE FUNCTION public.djs_store_pricing_rules_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  BEGIN
    RAISE EXCEPTION 'store pricing rules cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_store_pricing_rules_guard';
  END $$;

  CREATE TRIGGER djs_store_pricing_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON public.store_pricing_rule_revisions FOR EACH ROW EXECUTE FUNCTION public.djs_store_pricing_rules_guard();
  CREATE CONSTRAINT TRIGGER djs_store_pricing_rules_successor AFTER UPDATE ON public.store_pricing_rule_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.djs_store_pricing_rules_successor_check();
  CREATE TRIGGER djs_store_pricing_rules_truncate BEFORE TRUNCATE ON public.store_pricing_rule_revisions FOR EACH STATEMENT EXECUTE FUNCTION public.djs_store_pricing_rules_no_truncate();
  `)
}

/** Refuses while any revision exists: rolling back must never destroy the store's pricing-rule history. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE public.store_pricing_rule_revisions IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.store_pricing_rule_revisions) THEN
      RAISE EXCEPTION 'R29-S3a rollback refused: store pricing-rule history exists';
    END IF;
  END $$;
  DROP TRIGGER djs_store_pricing_rules_truncate ON public.store_pricing_rule_revisions;
  DROP TRIGGER djs_store_pricing_rules_successor ON public.store_pricing_rule_revisions;
  DROP TRIGGER djs_store_pricing_rules_guard ON public.store_pricing_rule_revisions;
  DROP FUNCTION public.djs_store_pricing_rules_no_truncate();
  DROP FUNCTION public.djs_store_pricing_rules_successor_check();
  DROP FUNCTION public.djs_store_pricing_rules_guard();
  DROP TABLE public.store_pricing_rule_revisions;
  `)
}
