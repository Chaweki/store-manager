import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

// The owner's calculated-price approvals. The first block
// is what `payload migrate:create` generated for the collection; the guards
// after it are hand-written and make the database, not the application,
// enforce the approval rules on every path:
// - append-only: the only update is superseding the draft's live approval,
//   once, inside the transaction that records its successor; no delete, no
//   truncate, and a referenced product, draft, quote, acknowledgement or user
//   cannot be deleted (the generated ON DELETE SET NULL becomes an update the
//   guard refuses);
// - one live approval per draft, one approval per session;
// - every new approval bound to its product's current draft at exactly the
//   approved revision and digest, with that draft's gold quote still active,
//   a USD store, the draft's exact amounts, tax mode and rate, legal tax rule
//   and basis flag; the acknowledgement exactly when below the basis, bound to
//   this calculation; for every line, the live review of that line, resolved
//   (making scope "none" or "specified" with no included charge, every charge
//   "distinct"); the product row's selling-price facts unchanged; an active
//   owner as approver, through one of that owner's existing sessions.
// Rows are read FOR SHARE in the order every calculated-price writer uses
// (product, store currency, quote, draft, reviews), so a concurrent publish,
// price edit, draft save, quote replacement or review supersession either
// waits for the approval or is seen by it. The acknowledgement is read
// without a lock: it is immutable (its own guard), and FOR SHARE would need an
// UPDATE privilege the runtime role does not have. No advisory lock is taken;
// nothing here writes jewelry_products, their versions, store_currency,
// gold_quotes, drafts, reviews or acknowledgements.
//
// What the database cannot check, the service does under the same locks
// (src/cms/calculated-price-approvals.ts): the statement version in force,
// the session's 5-minute freshness, and the server's reproduction of the
// calculation.

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_calculated_price_approvals_quote_karat" AS ENUM('18', '21', '22', '24');
  CREATE TABLE "calculated_price_approvals" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"product_id" integer NOT NULL,
  	"draft_id" integer NOT NULL,
  	"draft_revision" numeric NOT NULL,
  	"calculation_digest" varchar NOT NULL,
  	"gold_quote_id" integer NOT NULL,
  	"quote_karat" "enum_calculated_price_approvals_quote_karat" NOT NULL,
  	"quote_revision" numeric NOT NULL,
  	"quote_usd_per_gram" varchar NOT NULL,
  	"pricing_currency" varchar NOT NULL,
  	"net_minor" varchar NOT NULL,
  	"tax_minor" varchar NOT NULL,
  	"gross_minor" varchar NOT NULL,
  	"tax_mode" varchar NOT NULL,
  	"tax_rate_percent" varchar NOT NULL,
  	"stated_jurisdiction" varchar NOT NULL,
  	"legal_tax_rule" varchar NOT NULL,
  	"below_valuation_basis" boolean DEFAULT false NOT NULL,
  	"basis_acknowledgement_id" integer,
  	"overlap_review_ids" jsonb NOT NULL,
  	"selling_status" varchar,
  	"selling_pricing_method" varchar,
  	"selling_price_minor" numeric,
  	"selling_custom_price_minor" numeric,
  	"selling_currency" varchar,
  	"statement_version" varchar NOT NULL,
  	"statement_digest" varchar NOT NULL,
  	"auth_session_ref" varchar NOT NULL,
  	"auth_signed_in_at" timestamp(3) with time zone NOT NULL,
  	"approved_by_id" integer NOT NULL,
  	"supersedes_id" integer,
  	"superseded_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_product_id_jewelry_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_draft_id_calculated_price_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."calculated_price_drafts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_gold_quote_id_gold_quotes_id_fk" FOREIGN KEY ("gold_quote_id") REFERENCES "public"."gold_quotes"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_basis_acknowledgement_id_calculated_price_basis_acknowledgements_id_fk" FOREIGN KEY ("basis_acknowledgement_id") REFERENCES "public"."calculated_price_basis_acknowledgements"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_approvals" ADD CONSTRAINT "calculated_price_approvals_supersedes_id_calculated_price_approvals_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."calculated_price_approvals"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "calculated_price_approvals_product_idx" ON "calculated_price_approvals" USING btree ("product_id");
  CREATE INDEX "calculated_price_approvals_draft_idx" ON "calculated_price_approvals" USING btree ("draft_id");
  CREATE INDEX "calculated_price_approvals_gold_quote_idx" ON "calculated_price_approvals" USING btree ("gold_quote_id");
  CREATE INDEX "calculated_price_approvals_basis_acknowledgement_idx" ON "calculated_price_approvals" USING btree ("basis_acknowledgement_id");
  CREATE INDEX "calculated_price_approvals_approved_by_idx" ON "calculated_price_approvals" USING btree ("approved_by_id");
  CREATE INDEX "calculated_price_approvals_supersedes_idx" ON "calculated_price_approvals" USING btree ("supersedes_id");
  CREATE INDEX "calculated_price_approvals_updated_at_idx" ON "calculated_price_approvals" USING btree ("updated_at");
  CREATE INDEX "calculated_price_approvals_created_at_idx" ON "calculated_price_approvals" USING btree ("created_at");

  -- Hand-written guards (not generated by Payload).
  -- Values: whole numbers, digest and statement forms, cents as canonical integers with gross = net + tax (compared only once
  -- the forms are known, so a malformed value is a refusal, not a cast error), the canonical tax inputs, the jurisdiction
  -- format (AP-4), the acknowledgement exactly when below the basis, and the selling facts' forms (AP-5).
  ALTER TABLE calculated_price_approvals ADD CONSTRAINT calculated_price_approvals_values_check CHECK (
    draft_revision >= 1 AND draft_revision <= 2147483647 AND draft_revision = trunc(draft_revision)
    AND quote_revision >= 1 AND quote_revision <= 2147483647 AND quote_revision = trunc(quote_revision)
    AND calculation_digest ~ '^[0-9a-f]{64}$'
    AND quote_usd_per_gram ~ '^(0|[1-9][0-9]{0,5})[.][0-9]{4}$'
    AND pricing_currency = 'USD'
    AND CASE WHEN net_minor ~ '^(0|[1-9][0-9]{0,15})$' AND tax_minor ~ '^(0|[1-9][0-9]{0,15})$' AND gross_minor ~ '^(0|[1-9][0-9]{0,15})$'
          THEN gross_minor::numeric = net_minor::numeric + tax_minor::numeric
          ELSE false END
    AND tax_mode IN ('exclusive', 'inclusive')
    AND tax_rate_percent ~ '^(0|[1-9][0-9]{0,2})[.][0-9]{4}$'
    AND stated_jurisdiction ~ '^[A-Z]{2}$'
    AND legal_tax_rule = 'unsupported'
    AND jsonb_typeof(overlap_review_ids) = 'array' AND jsonb_array_length(overlap_review_ids) >= 1
    AND (basis_acknowledgement_id IS NULL) = (below_valuation_basis IS NOT TRUE)
    AND (selling_status IS NULL OR selling_status IN ('published', 'draft'))
    AND (selling_pricing_method IS NULL OR selling_pricing_method IN ('fixed', 'custom'))
    AND (selling_currency IS NULL OR selling_currency IN ('EUR', 'USD', 'AED', 'DZD'))
    AND (selling_price_minor IS NULL OR selling_price_minor = trunc(selling_price_minor))
    AND (selling_custom_price_minor IS NULL OR selling_custom_price_minor = trunc(selling_custom_price_minor))
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'
    AND statement_digest ~ '^[0-9a-f]{64}$'
    AND auth_session_ref ~ '^[0-9a-f]{64}$');
  CREATE UNIQUE INDEX calculated_price_approvals_one_live_per_draft ON calculated_price_approvals (draft_id) WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX calculated_price_approvals_supersedes_once ON calculated_price_approvals (supersedes_id) WHERE supersedes_id IS NOT NULL;
  CREATE UNIQUE INDEX calculated_price_approvals_one_per_session ON calculated_price_approvals (auth_session_ref);

  CREATE FUNCTION djs_calc_approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    product record;
    setting record;
    draft record;
    quote record;
    quote_found boolean;
    acknowledgement record;
    approver record;
    previous record;
    charges jsonb;
    line_count integer;
    review_ids bigint[];
    matching integer;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'calculated-price approvals cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new approval must be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate an approval.
      NEW.created_at := instant;
      NEW.updated_at := instant;

      -- 1. The product row, FOR SHARE: a concurrent publish, hide or price edit waits for this transaction.
      SELECT _status::text AS status, pricing_method::text AS pricing_method, price_minor, custom_price_minor, currency::text AS currency
        INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an approval needs its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
      END IF;
      -- 2. The store sells in USD: a calculated price exists only in USD.
      SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
      IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
        RAISE EXCEPTION 'an approval needs a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_currency';
      END IF;
      -- 3. The quote, then the draft, FOR SHARE: the draft must be its product's current draft at exactly the approved
      --    revision, digest and quote binding, and the quote still the active quote of its karat, as bound.
      SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = NEW.gold_quote_id FOR SHARE;
      quote_found := FOUND;
      SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat,
             canonical_inputs, evidence, pricing_currency, net_minor, tax_minor, gross_minor, below_valuation_basis, legal_tax_rule
        INTO draft FROM public.calculated_price_drafts WHERE id = NEW.draft_id FOR SHARE;
      IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
         OR draft.revision <> NEW.draft_revision OR draft.calculation_digest <> NEW.calculation_digest
         OR draft.gold_quote_id IS DISTINCT FROM NEW.gold_quote_id OR draft.karat <> NEW.quote_karat::text
         OR draft.quote_revision <> NEW.quote_revision OR draft.quote_usd_per_gram <> NEW.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an approval must bind to its product''s current draft, revision, digest and quote' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_draft';
      END IF;
      IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat <> draft.karat
         OR quote.revision <> draft.quote_revision OR quote.usd_per_gram <> draft.quote_usd_per_gram THEN
        RAISE EXCEPTION 'an approval needs the draft''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_quote';
      END IF;
      -- The approved values are the draft's: amounts, the canonical tax mode and rate, the legal tax rule, the basis flag.
      IF NEW.pricing_currency IS DISTINCT FROM draft.pricing_currency OR NEW.net_minor IS DISTINCT FROM draft.net_minor
         OR NEW.tax_minor IS DISTINCT FROM draft.tax_minor OR NEW.gross_minor IS DISTINCT FROM draft.gross_minor
         OR NEW.tax_mode IS DISTINCT FROM draft.canonical_inputs->'tax'->>'mode'
         OR NEW.tax_rate_percent IS DISTINCT FROM draft.canonical_inputs->'tax'->>'ratePercent'
         OR NEW.legal_tax_rule IS DISTINCT FROM draft.legal_tax_rule OR NEW.below_valuation_basis IS DISTINCT FROM draft.below_valuation_basis THEN
        RAISE EXCEPTION 'an approval must copy the draft''s amounts, tax inputs, legal tax rule and basis flag' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_values';
      END IF;
      -- 4. The acknowledgement, exactly when below the basis, bound to this calculation with the draft's exact basis and net.
      IF draft.below_valuation_basis THEN
        SELECT draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram, valuation_basis, exact_net
          INTO acknowledgement FROM public.calculated_price_basis_acknowledgements WHERE id = NEW.basis_acknowledgement_id;
        IF NOT FOUND OR acknowledgement.draft_id IS DISTINCT FROM NEW.draft_id OR acknowledgement.draft_revision <> draft.revision
           OR acknowledgement.calculation_digest <> draft.calculation_digest OR acknowledgement.gold_quote_id IS DISTINCT FROM draft.gold_quote_id
           OR acknowledgement.karat <> draft.karat OR acknowledgement.quote_revision <> draft.quote_revision
           OR acknowledgement.quote_usd_per_gram <> draft.quote_usd_per_gram
           OR acknowledgement.valuation_basis IS DISTINCT FROM draft.evidence->>'valuationBasis'
           OR acknowledgement.exact_net IS DISTINCT FROM draft.evidence->>'exactNet' THEN
          RAISE EXCEPTION 'a below-basis approval needs this calculation''s acknowledgement' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_acknowledgement';
        END IF;
      ELSIF NEW.basis_acknowledgement_id IS NOT NULL THEN
        RAISE EXCEPTION 'an approval at or above the basis names no acknowledgement' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_acknowledgement';
      END IF;
      -- 5. The reviews: element i is the live review of line i (0 = making) of this draft, revision and digest, with the
      --    line's identity, resolved: a "none" or "specified" making scope that includes no charge, every charge "distinct".
      charges := draft.canonical_inputs->'charges';
      IF jsonb_typeof(charges) IS DISTINCT FROM 'array' OR jsonb_typeof(NEW.overlap_review_ids) IS DISTINCT FROM 'array'
         OR jsonb_array_length(NEW.overlap_review_ids) <> jsonb_array_length(charges) + 1
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.overlap_review_ids) AS element(value)
                    WHERE jsonb_typeof(element.value) <> 'number' OR (element.value #>> '{}') !~ '^[1-9][0-9]{0,9}$') THEN
        RAISE EXCEPTION 'an approval names one review per line of its draft' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_reviews';
      END IF;
      line_count := jsonb_array_length(charges) + 1;
      review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(NEW.overlap_review_ids) AS element(value));
      PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
      SELECT count(*) INTO matching
        FROM jsonb_array_elements(NEW.overlap_review_ids) WITH ORDINALITY AS element(value, position)
        JOIN public.calculated_price_overlap_reviews review ON review.id = (element.value #>> '{}')::bigint
       WHERE review.draft_id = NEW.draft_id AND review.draft_revision = draft.revision AND review.calculation_digest = draft.calculation_digest
         AND review.superseded_at IS NULL AND review.line = element.position - 1
         AND review.identity_key IS NOT DISTINCT FROM (CASE WHEN element.position = 1 THEN 'making' ELSE charges->((element.position - 2)::int)->>'identityKey' END)
         AND (CASE WHEN element.position = 1
                THEN review.decision IS NULL AND review.making_scope::text IN ('none', 'specified') AND review.making_included_keys = '[]'::jsonb
                ELSE review.making_scope IS NULL AND review.decision::text = 'distinct' END);
      IF matching <> line_count THEN
        RAISE EXCEPTION 'every line of an approved draft needs its live, resolved review' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_reviews';
      END IF;
      -- 6. The selling-price facts it leaves in place are the product row's, raw (AP-5).
      IF product.status IS DISTINCT FROM NEW.selling_status OR product.pricing_method IS DISTINCT FROM NEW.selling_pricing_method
         OR product.price_minor IS DISTINCT FROM NEW.selling_price_minor OR product.custom_price_minor IS DISTINCT FROM NEW.selling_custom_price_minor
         OR product.currency IS DISTINCT FROM NEW.selling_currency THEN
        RAISE EXCEPTION 'an approval must bind the product''s selling-price facts' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_selling';
      END IF;
      -- 7. The approver is an active owner, approving through one of that owner's existing sessions, signed in when recorded.
      SELECT role::text AS role, active INTO approver FROM public.users WHERE id = NEW.approved_by_id;
      IF NOT FOUND OR approver.active IS NOT TRUE OR approver.role IS DISTINCT FROM 'owner' THEN
        RAISE EXCEPTION 'an approval needs an active owner' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_approver';
      END IF;
      PERFORM 1 FROM public.users_sessions
        WHERE _parent_id = NEW.approved_by_id AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = NEW.auth_session_ref AND created_at = NEW.auth_signed_in_at;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an approval needs one of its approver''s sessions' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_session';
      END IF;
      -- 8. A first approval only while none is live; a successor only for the draft's live approval, superseded in this transaction.
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.calculated_price_approvals WHERE draft_id = NEW.draft_id AND superseded_at IS NULL;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first approval reports the same error.
          RAISE EXCEPTION 'this draft already has a live approval' USING ERRCODE = '23505', CONSTRAINT = 'djs_calc_approval_first';
        END IF;
      ELSE
        SELECT draft_id, superseded_at, created_at INTO previous FROM public.calculated_price_approvals WHERE id = NEW.supersedes_id;
        IF NOT FOUND OR previous.draft_id IS DISTINCT FROM NEW.draft_id OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a new approval must supersede its draft''s live approval in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding the live approval, once. Whole-row comparison, so a column
    -- added later is immutable too, and the SET NULL of a deleted product, draft, quote, acknowledgement or user is refused.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' - 'updated_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' - 'updated_at' THEN
      RAISE EXCEPTION 'calculated-price approvals are immutable; only superseding the live approval is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
    END IF;
    NEW.superseded_at := instant;
    NEW.updated_at := instant;
    RETURN NEW;
  END $$;
  CREATE FUNCTION djs_calc_approval_successor_check() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.superseded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.calculated_price_approvals WHERE supersedes_id = NEW.id) THEN
      RAISE EXCEPTION 'a superseded approval needs its successor in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
    END IF;
    RETURN NULL;
  END $$;
  CREATE FUNCTION djs_calc_approval_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'calculated-price approvals cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_guard';
  END $$;
  CREATE TRIGGER djs_calc_approval_guard BEFORE INSERT OR UPDATE OR DELETE ON calculated_price_approvals FOR EACH ROW EXECUTE FUNCTION djs_calc_approval_guard();
  CREATE CONSTRAINT TRIGGER djs_calc_approval_successor AFTER UPDATE ON calculated_price_approvals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION djs_calc_approval_successor_check();
  CREATE TRIGGER djs_calc_approval_truncate BEFORE TRUNCATE ON calculated_price_approvals FOR EACH STATEMENT EXECUTE FUNCTION djs_calc_approval_no_truncate();
  `)
}

/** Refuses while any approval exists: rolling back must never destroy approval history. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE calculated_price_approvals IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.calculated_price_approvals) THEN
      RAISE EXCEPTION 'V2-09 calculated-price approval rollback refused: approval history exists';
    END IF;
  END $$;
  DROP TRIGGER djs_calc_approval_truncate ON calculated_price_approvals;
  DROP TRIGGER djs_calc_approval_successor ON calculated_price_approvals;
  DROP TRIGGER djs_calc_approval_guard ON calculated_price_approvals;
  DROP FUNCTION djs_calc_approval_no_truncate();
  DROP FUNCTION djs_calc_approval_successor_check();
  DROP FUNCTION djs_calc_approval_guard();
  DROP TABLE "calculated_price_approvals";
  DROP TYPE "public"."enum_calculated_price_approvals_quote_karat";
  `)
}
