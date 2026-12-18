import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

// Making-charge overlap reviews and below-valuation-basis
// acknowledgements. The first block is what `payload migrate:create`
// generated for the two collections; the guards after it are hand-written and
// make the database, not the application, enforce the decision rules on every
// path:
// - append-only rows: reviews are superseded only inside the transaction that
//   records the line's next review; acknowledgements are never updated;
// - every new record bound to its product's current calculated-price draft at
//   exactly the reviewed revision and calculation digest, and to that draft's
//   gold quote while it is still the active quote of its karat (both read FOR
//   SHARE, so a concurrent draft save or quote replacement either waits or is
//   seen);
// - a review names a line the draft has, with that line's canonical identity;
// - an acknowledgement only for a draft below its valuation basis, with the
//   draft's exact basis and net;
// - nothing can be deleted or truncated, and a product, draft, quote or user
//   that a record references cannot be deleted (the generated ON DELETE SET
//   NULL becomes an update the guard refuses).
// No advisory lock is added; these writes never take 207209. Nothing here
// touches jewelry_products, their versions, store_currency, gold_quotes or
// calculated_price_drafts.

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_calculated_price_overlap_reviews_decision" AS ENUM('distinct', 'included_in_making', 'partially_included');
  CREATE TYPE "public"."enum_calculated_price_overlap_reviews_making_scope" AS ENUM('none', 'specified', 'unknown');
  CREATE TYPE "public"."enum_calculated_price_basis_acknowledgements_quote_karat" AS ENUM('18', '21', '22', '24');
  CREATE TABLE "calculated_price_overlap_reviews" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"product_id" integer NOT NULL,
  	"draft_id" integer NOT NULL,
  	"draft_revision" numeric NOT NULL,
  	"calculation_digest" varchar NOT NULL,
  	"line" numeric NOT NULL,
  	"identity_key" varchar NOT NULL,
  	"decision" "enum_calculated_price_overlap_reviews_decision",
  	"making_scope" "enum_calculated_price_overlap_reviews_making_scope",
  	"making_included_keys" jsonb,
  	"evidence_reference" varchar NOT NULL,
  	"reason" varchar NOT NULL,
  	"reviewed_by_id" integer NOT NULL,
  	"supersedes_id" integer,
  	"superseded_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "calculated_price_basis_acknowledgements" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"product_id" integer NOT NULL,
  	"draft_id" integer NOT NULL,
  	"draft_revision" numeric NOT NULL,
  	"calculation_digest" varchar NOT NULL,
  	"gold_quote_id" integer NOT NULL,
  	"quote_karat" "enum_calculated_price_basis_acknowledgements_quote_karat" NOT NULL,
  	"quote_revision" numeric NOT NULL,
  	"quote_usd_per_gram" varchar NOT NULL,
  	"valuation_basis" varchar NOT NULL,
  	"exact_net" varchar NOT NULL,
  	"statement_version" varchar NOT NULL,
  	"acknowledged_by_id" integer NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  ALTER TABLE "calculated_price_overlap_reviews" ADD CONSTRAINT "calculated_price_overlap_reviews_product_id_jewelry_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_overlap_reviews" ADD CONSTRAINT "calculated_price_overlap_reviews_draft_id_calculated_price_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."calculated_price_drafts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_overlap_reviews" ADD CONSTRAINT "calculated_price_overlap_reviews_reviewed_by_id_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_overlap_reviews" ADD CONSTRAINT "calculated_price_overlap_reviews_supersedes_id_calculated_price_overlap_reviews_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."calculated_price_overlap_reviews"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_basis_acknowledgements" ADD CONSTRAINT "calculated_price_basis_acknowledgements_product_id_jewelry_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_basis_acknowledgements" ADD CONSTRAINT "calculated_price_basis_acknowledgements_draft_id_calculated_price_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."calculated_price_drafts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_basis_acknowledgements" ADD CONSTRAINT "calculated_price_basis_acknowledgements_gold_quote_id_gold_quotes_id_fk" FOREIGN KEY ("gold_quote_id") REFERENCES "public"."gold_quotes"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_basis_acknowledgements" ADD CONSTRAINT "calculated_price_basis_acknowledgements_acknowledged_by_id_users_id_fk" FOREIGN KEY ("acknowledged_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "calculated_price_overlap_reviews_product_idx" ON "calculated_price_overlap_reviews" USING btree ("product_id");
  CREATE INDEX "calculated_price_overlap_reviews_draft_idx" ON "calculated_price_overlap_reviews" USING btree ("draft_id");
  CREATE INDEX "calculated_price_overlap_reviews_reviewed_by_idx" ON "calculated_price_overlap_reviews" USING btree ("reviewed_by_id");
  CREATE INDEX "calculated_price_overlap_reviews_supersedes_idx" ON "calculated_price_overlap_reviews" USING btree ("supersedes_id");
  CREATE INDEX "calculated_price_overlap_reviews_updated_at_idx" ON "calculated_price_overlap_reviews" USING btree ("updated_at");
  CREATE INDEX "calculated_price_overlap_reviews_created_at_idx" ON "calculated_price_overlap_reviews" USING btree ("created_at");
  CREATE INDEX "calculated_price_basis_acknowledgements_product_idx" ON "calculated_price_basis_acknowledgements" USING btree ("product_id");
  CREATE INDEX "calculated_price_basis_acknowledgements_draft_idx" ON "calculated_price_basis_acknowledgements" USING btree ("draft_id");
  CREATE INDEX "calculated_price_basis_acknowledgements_gold_quote_idx" ON "calculated_price_basis_acknowledgements" USING btree ("gold_quote_id");
  CREATE INDEX "calculated_price_basis_acknowledgements_acknowledged_by_idx" ON "calculated_price_basis_acknowledgements" USING btree ("acknowledged_by_id");
  CREATE INDEX "calculated_price_basis_acknowledgements_updated_at_idx" ON "calculated_price_basis_acknowledgements" USING btree ("updated_at");
  CREATE INDEX "calculated_price_basis_acknowledgements_created_at_idx" ON "calculated_price_basis_acknowledgements" USING btree ("created_at");

  -- Hand-written guards (not generated by Payload).
  -- Reviews: whole numbers, a SHA-256 digest, bounded non-blank free text, and the two line shapes:
  -- line 0 is the making charge (a scope, the included charges' identity keys, no decision);
  -- lines 1..n are itemized charges (a decision, no scope). Only a "specified" making scope may include charges.
  ALTER TABLE calculated_price_overlap_reviews ADD CONSTRAINT calculated_price_overlap_reviews_numbers_check CHECK (
    draft_revision >= 1 AND draft_revision <= 2147483647 AND draft_revision = trunc(draft_revision)
    AND line >= 0 AND line <= 2147483647 AND line = trunc(line));
  ALTER TABLE calculated_price_overlap_reviews ADD CONSTRAINT calculated_price_overlap_reviews_shape_check CHECK (
    calculation_digest ~ '^[0-9a-f]{64}$'
    AND char_length(evidence_reference) <= 500 AND evidence_reference ~ '[^[:space:]]'
    AND char_length(reason) <= 2000 AND reason ~ '[^[:space:]]'
    AND CASE WHEN line = 0 THEN
          identity_key = 'making' AND decision IS NULL AND making_scope IS NOT NULL
          AND making_included_keys IS NOT NULL AND jsonb_typeof(making_included_keys) = 'array'
          AND (making_scope = 'specified' OR making_included_keys = '[]'::jsonb)
        ELSE
          identity_key <> 'making' AND decision IS NOT NULL AND making_scope IS NULL AND making_included_keys IS NULL
        END);
  CREATE UNIQUE INDEX calculated_price_overlap_reviews_one_live_per_line ON calculated_price_overlap_reviews (draft_id, line) WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX calculated_price_overlap_reviews_supersedes_once ON calculated_price_overlap_reviews (supersedes_id) WHERE supersedes_id IS NOT NULL;

  -- Acknowledgements: whole numbers, a SHA-256 digest, the stored quote and "n/d" evidence forms, a statement version, one per draft.
  ALTER TABLE calculated_price_basis_acknowledgements ADD CONSTRAINT calculated_price_basis_acknowledgements_values_check CHECK (
    draft_revision >= 1 AND draft_revision <= 2147483647 AND draft_revision = trunc(draft_revision)
    AND quote_revision >= 1 AND quote_revision <= 2147483647 AND quote_revision = trunc(quote_revision)
    AND calculation_digest ~ '^[0-9a-f]{64}$'
    AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'
    AND valuation_basis ~ '^(0|[1-9][0-9]*)/[1-9][0-9]*$' AND char_length(valuation_basis) <= 600
    AND exact_net ~ '^(0|[1-9][0-9]*)/[1-9][0-9]*$' AND char_length(exact_net) <= 600
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$');
  CREATE UNIQUE INDEX calculated_price_basis_acknowledgements_one_per_draft ON calculated_price_basis_acknowledgements (draft_id);

  CREATE FUNCTION djs_overlap_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    bound_quote integer;
    quote_found boolean;
    draft record;
    quote record;
    previous record;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'overlap reviews cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new overlap review must be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate a review.
      NEW.created_at := instant;
      NEW.updated_at := instant;
      -- Locks in the order every calculated-price writer uses: the gold quote, then the draft. A draft's quote
      -- binding never changes, so it is read once without a lock to find the quote.
      SELECT gold_quote_id INTO bound_quote FROM public.calculated_price_drafts WHERE id = NEW.draft_id;
      -- The draft's gold quote must still be the active quote of its karat, as bound (compared after the draft is read).
      SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = bound_quote FOR SHARE;
      quote_found := FOUND;
      -- The reviewed draft must be its product's current draft, at exactly the reviewed revision and digest.
      -- FOR SHARE makes a concurrent draft save wait for this transaction, or makes this one see the new revision and refuse.
      SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat, canonical_inputs
        INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
         OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest THEN
        RAISE EXCEPTION 'an overlap review must bind to its product''s current draft, revision and digest' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_draft';
      END IF;
      IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat <> draft.karat
         OR quote.revision <> draft.quote_revision OR quote.usd_per_gram <> draft.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an overlap review needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_quote';
      END IF;
      -- The line must be one the draft has: an itemized charge carries that charge's canonical identity key.
      IF NEW.line <> trunc(NEW.line) OR NEW.line > jsonb_array_length(draft.canonical_inputs->'charges')
         OR (NEW.line >= 1 AND (draft.canonical_inputs->'charges'->((NEW.line - 1)::int)->>'identityKey') IS DISTINCT FROM NEW.identity_key) THEN
        RAISE EXCEPTION 'an overlap review must name a line of the draft with its identity' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_line';
      END IF;
      -- The making scope may include only this draft's charges, each once.
      IF NEW.line = 0 AND (
           EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.making_included_keys) AS included(value)
                   WHERE jsonb_typeof(included.value) <> 'string'
                      OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(draft.canonical_inputs->'charges') AS charge(value)
                                     WHERE charge.value->>'identityKey' = included.value #>> '{}'))
           OR (SELECT count(*) FROM jsonb_array_elements(NEW.making_included_keys)) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements(NEW.making_included_keys))) THEN
        RAISE EXCEPTION 'a making scope may include only this draft''s charges, each once' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_line';
      END IF;
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE draft_id = NEW.draft_id AND line = NEW.line AND superseded_at IS NULL;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first review reports the same error.
          RAISE EXCEPTION 'this line already has a live overlap review' USING ERRCODE = '23505', CONSTRAINT = 'djs_overlap_review_first';
        END IF;
      ELSE
        SELECT draft_id, line, superseded_at, created_at INTO previous FROM public.calculated_price_overlap_reviews WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.draft_id IS DISTINCT FROM NEW.draft_id OR previous.line <> NEW.line
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a new review must supersede its line''s live review in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the live review, once.
    -- Whole-row comparison, so a column added later is immutable too, and the
    -- SET NULL of a deleted product, draft or user is refused here.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'overlap reviews are immutable; only superseding the live review is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END $$;
  CREATE FUNCTION djs_overlap_review_successor_check() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.superseded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.calculated_price_overlap_reviews WHERE supersedes_id = NEW.id) THEN
      RAISE EXCEPTION 'a superseded overlap review needs its successor in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
    END IF;
    RETURN NULL;
  END $$;
  CREATE FUNCTION djs_overlap_review_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'overlap reviews cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_overlap_review_guard';
  END $$;
  CREATE TRIGGER djs_overlap_review_guard BEFORE INSERT OR UPDATE OR DELETE ON calculated_price_overlap_reviews FOR EACH ROW EXECUTE FUNCTION djs_overlap_review_guard();
  CREATE CONSTRAINT TRIGGER djs_overlap_review_successor AFTER UPDATE ON calculated_price_overlap_reviews DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION djs_overlap_review_successor_check();
  CREATE TRIGGER djs_overlap_review_truncate BEFORE TRUNCATE ON calculated_price_overlap_reviews FOR EACH STATEMENT EXECUTE FUNCTION djs_overlap_review_no_truncate();

  CREATE FUNCTION djs_basis_ack_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    draft record;
    quote record;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    -- Immutable: no update (including the SET NULL of a deleted product, draft, quote or user) and no delete.
    IF TG_OP <> 'INSERT' THEN
      RAISE EXCEPTION 'below-basis acknowledgements are immutable' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_guard';
    END IF;
    NEW.created_at := instant;
    NEW.updated_at := instant;
    -- The bound quote must still be the active quote of its karat, as bound. Locked before the draft,
    -- the order every calculated-price writer uses (quote, then draft).
    SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = NEW.gold_quote_id FOR SHARE;
    IF NOT FOUND OR quote.superseded_at IS NOT NULL OR quote.karat <> NEW.quote_karat::text
       OR quote.revision <> NEW.quote_revision OR quote.usd_per_gram <> NEW.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an acknowledgement needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_quote';
    END IF;
    -- The acknowledged draft must be its product's current draft, with exactly this revision, digest and quote binding.
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat, below_valuation_basis, evidence
      INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
       OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM NEW.gold_quote_id OR draft.karat <> NEW.quote_karat::text
       OR draft.quote_revision <> NEW.quote_revision OR draft.quote_usd_per_gram <> NEW.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an acknowledgement must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_draft';
    END IF;
    -- Only below the valuation basis, with the draft's exact stored basis and net.
    IF draft.below_valuation_basis IS NOT TRUE OR draft.evidence->>'valuationBasis' IS DISTINCT FROM NEW.valuation_basis
       OR draft.evidence->>'exactNet' IS DISTINCT FROM NEW.exact_net THEN
      RAISE EXCEPTION 'an acknowledgement needs a draft below its valuation basis, with its exact basis and net' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_basis';
    END IF;
    RETURN NEW;
  END $$;
  CREATE FUNCTION djs_basis_ack_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'below-basis acknowledgements cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_basis_ack_guard';
  END $$;
  CREATE TRIGGER djs_basis_ack_guard BEFORE INSERT OR UPDATE OR DELETE ON calculated_price_basis_acknowledgements FOR EACH ROW EXECUTE FUNCTION djs_basis_ack_guard();
  CREATE TRIGGER djs_basis_ack_truncate BEFORE TRUNCATE ON calculated_price_basis_acknowledgements FOR EACH STATEMENT EXECUTE FUNCTION djs_basis_ack_no_truncate();
  `)
}

/** Refuses while any review or acknowledgement exists: rolling back must never destroy decision history. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE calculated_price_overlap_reviews, calculated_price_basis_acknowledgements IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.calculated_price_overlap_reviews) OR EXISTS (SELECT 1 FROM public.calculated_price_basis_acknowledgements) THEN
      RAISE EXCEPTION 'V2-09 calculated-price review rollback refused: review or acknowledgement history exists';
    END IF;
  END $$;
  DROP TRIGGER djs_basis_ack_truncate ON calculated_price_basis_acknowledgements;
  DROP TRIGGER djs_basis_ack_guard ON calculated_price_basis_acknowledgements;
  DROP TRIGGER djs_overlap_review_truncate ON calculated_price_overlap_reviews;
  DROP TRIGGER djs_overlap_review_successor ON calculated_price_overlap_reviews;
  DROP TRIGGER djs_overlap_review_guard ON calculated_price_overlap_reviews;
  DROP FUNCTION djs_basis_ack_no_truncate();
  DROP FUNCTION djs_basis_ack_guard();
  DROP FUNCTION djs_overlap_review_no_truncate();
  DROP FUNCTION djs_overlap_review_successor_check();
  DROP FUNCTION djs_overlap_review_guard();
  DROP TABLE "calculated_price_overlap_reviews";
  DROP TABLE "calculated_price_basis_acknowledgements";
  DROP TYPE "public"."enum_calculated_price_overlap_reviews_decision";
  DROP TYPE "public"."enum_calculated_price_overlap_reviews_making_scope";
  DROP TYPE "public"."enum_calculated_price_basis_acknowledgements_quote_karat";
  `)
}
