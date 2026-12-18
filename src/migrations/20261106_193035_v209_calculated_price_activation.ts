import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

// Calculated-price activation and publication. The first block is what
// `payload migrate:create` generated from the collections: the `calculated`
// pricing method, the product's versioned calculatedPriceMinor and
// calculatedActivation, the activations table, and the approvals' sixth
// selling fact (the main row's calculated amount, for a product that already
// sells a calculated price). The guards after it are hand-written and make the
// database, not the application, enforce the activation invariants on every path:
// - a product row or version whose method is calculated names an
//   activation of the same product, with the same whole USD amount;
// - an activation is inserted only for its product's live approval, valid
//   on every binding (current draft, active quote, live reviews, the selling
//   facts it left in place), for the approval's gross amount, by an active
//   owner through one of that owner's sessions, a session that approved
//   nothing; activations are insert-only (no update, delete or truncate);
// - when the main row goes on sale with a calculated price (published now, and
//   not already published with this activation: a content re-publication is
//   not a new price on sale), the activation's approval is valid on every
//   binding at that moment;
// - the currency guards count calculated amounts as priced records.
// Rows are read FOR SHARE in every calculated-price writer's order (product,
// store currency, quote, draft, reviews, approval). Activations are read
// without a lock: they are immutable, and the runtime role has no UPDATE.
// Methods are compared as text: the enum value is added in this transaction,
// and PostgreSQL refuses to use a new enum value before it commits.
//
// What the database cannot check, the services do under the same locks
// (src/cms/calculated-price-activations.ts, the Products hook): the statement
// versions in force, the session's freshness and the reproduction of the
// calculation.

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_jewelry_products_pricing_method" ADD VALUE 'calculated';
  ALTER TYPE "public"."enum__jewelry_products_v_version_pricing_method" ADD VALUE 'calculated';
  CREATE TABLE "calculated_price_activations" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"product_id" integer NOT NULL,
  	"approval_id" integer NOT NULL,
  	"amount_basis" varchar NOT NULL,
  	"amount_minor" numeric NOT NULL,
  	"pricing_currency" varchar NOT NULL,
  	"statement_version" varchar NOT NULL,
  	"statement_digest" varchar NOT NULL,
  	"auth_session_ref" varchar NOT NULL,
  	"auth_signed_in_at" timestamp(3) with time zone NOT NULL,
  	"activated_by_id" integer NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "jewelry_products" ADD COLUMN "calculated_price_minor" numeric;
  ALTER TABLE "jewelry_products" ADD COLUMN "calculated_activation_id" integer;
  ALTER TABLE "_jewelry_products_v" ADD COLUMN "version_calculated_price_minor" numeric;
  ALTER TABLE "_jewelry_products_v" ADD COLUMN "version_calculated_activation_id" integer;
  ALTER TABLE "calculated_price_approvals" ADD COLUMN "selling_calculated_price_minor" numeric;
  ALTER TABLE "calculated_price_activations" ADD CONSTRAINT "calculated_price_activations_product_id_jewelry_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_activations" ADD CONSTRAINT "calculated_price_activations_approval_id_calculated_price_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."calculated_price_approvals"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calculated_price_activations" ADD CONSTRAINT "calculated_price_activations_activated_by_id_users_id_fk" FOREIGN KEY ("activated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "calculated_price_activations_product_idx" ON "calculated_price_activations" USING btree ("product_id");
  CREATE INDEX "calculated_price_activations_approval_idx" ON "calculated_price_activations" USING btree ("approval_id");
  CREATE INDEX "calculated_price_activations_activated_by_idx" ON "calculated_price_activations" USING btree ("activated_by_id");
  CREATE INDEX "calculated_price_activations_updated_at_idx" ON "calculated_price_activations" USING btree ("updated_at");
  CREATE INDEX "calculated_price_activations_created_at_idx" ON "calculated_price_activations" USING btree ("created_at");
  ALTER TABLE "jewelry_products" ADD CONSTRAINT "jewelry_products_calculated_activation_id_calculated_price_activations_id_fk" FOREIGN KEY ("calculated_activation_id") REFERENCES "public"."calculated_price_activations"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v" ADD CONSTRAINT "_jewelry_products_v_version_calculated_activation_id_calculated_price_activations_id_fk" FOREIGN KEY ("version_calculated_activation_id") REFERENCES "public"."calculated_price_activations"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "jewelry_products_calculated_activation_idx" ON "jewelry_products" USING btree ("calculated_activation_id");
  CREATE INDEX "_jewelry_products_v_version_version_calculated_activatio_idx" ON "_jewelry_products_v" USING btree ("version_calculated_activation_id");

  -- Hand-written guards (not generated by Payload).
  -- 1. Activations: values, and one activation per session (P5-1).
  ALTER TABLE calculated_price_activations ADD CONSTRAINT calculated_price_activations_values_check CHECK (
    amount_basis = 'gross'
    AND amount_minor >= 1 AND amount_minor <= 9007199254740991 AND amount_minor = trunc(amount_minor)
    AND pricing_currency = 'USD'
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'
    AND statement_digest ~ '^[0-9a-f]{64}$'
    AND auth_session_ref ~ '^[0-9a-f]{64}$');
  CREATE UNIQUE INDEX calculated_price_activations_one_per_session ON calculated_price_activations (auth_session_ref);

  -- 2. Every activation binds its product's live, valid approval, at database time (I-2). The approval's binding is
  --    immutable but for superseded_at, so it is read first without a lock; then the rows are locked FOR SHARE in every
  --    calculated-price writer's order: product, store currency, quote, draft, reviews, approval.
  CREATE FUNCTION djs_calc_activation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    product record;
    setting record;
    approval record;
    draft record;
    quote record;
    quote_found boolean;
    activator record;
    review_ids bigint[];
    live_reviews integer;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'calculated-price activations cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_guard';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      -- Includes the SET NULL of a deleted product, approval or user: what an activation references cannot be deleted.
      RAISE EXCEPTION 'calculated-price activations are immutable' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_guard';
    END IF;
    -- The database owns the time.
    NEW.created_at := instant;
    NEW.updated_at := instant;
    -- The product row, FOR SHARE: the facts on sale; a concurrent publish or hide waits.
    SELECT _status::text AS status, pricing_method::text AS pricing_method, price_minor, custom_price_minor, calculated_price_minor, currency::text AS currency
      INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
    IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION 'an activation needs a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_currency';
    END IF;
    SELECT product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram,
           pricing_currency, gross_minor, overlap_review_ids, selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor,
           selling_calculated_price_minor, selling_currency
      INTO approval FROM public.calculated_price_approvals WHERE id = NEW.approval_id;
    IF NOT FOUND OR approval.product_id IS DISTINCT FROM NEW.product_id THEN
      RAISE EXCEPTION 'an activation needs an approval of its product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = approval.gold_quote_id FOR SHARE;
    quote_found := FOUND;
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat
      INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM NEW.product_id
       OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM approval.gold_quote_id OR draft.karat <> approval.karat
       OR draft.quote_revision <> approval.quote_revision OR draft.quote_usd_per_gram <> approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an activation needs its approval''s draft to be the product''s current draft' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_draft';
    END IF;
    IF NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat <> approval.karat
       OR quote.revision <> approval.quote_revision OR quote.usd_per_gram <> approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'an activation needs its approval''s gold quote to be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_quote';
    END IF;
    review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(approval.overlap_review_ids) AS element(value));
    PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
    SELECT count(*) INTO live_reviews FROM public.calculated_price_overlap_reviews
     WHERE id = ANY (review_ids) AND draft_id = approval.draft_id AND superseded_at IS NULL;
    IF live_reviews <> cardinality(review_ids) THEN
      RAISE EXCEPTION 'an activation needs its approval''s reviews to be live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_reviews';
    END IF;
    PERFORM 1 FROM public.calculated_price_approvals WHERE id = NEW.approval_id AND superseded_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs a live approval' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_approval';
    END IF;
    -- Nothing was put on sale or hidden since the approval: its selling facts are still the product row's, raw (AP-5).
    IF approval.selling_status IS DISTINCT FROM product.status OR approval.selling_pricing_method IS DISTINCT FROM product.pricing_method
       OR approval.selling_price_minor IS DISTINCT FROM product.price_minor OR approval.selling_custom_price_minor IS DISTINCT FROM product.custom_price_minor
       OR approval.selling_calculated_price_minor IS DISTINCT FROM product.calculated_price_minor OR approval.selling_currency IS DISTINCT FROM product.currency THEN
      RAISE EXCEPTION 'an activation needs its approval''s selling facts to be the product''s' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_selling';
    END IF;
    -- The amount is the approval's gross, in USD (P5-2). The approval's own check makes gross_minor a canonical integer.
    IF NEW.amount_basis IS DISTINCT FROM 'gross' OR NEW.pricing_currency IS DISTINCT FROM 'USD' OR approval.pricing_currency IS DISTINCT FROM 'USD'
       OR NEW.amount_minor IS DISTINCT FROM approval.gross_minor::numeric THEN
      RAISE EXCEPTION 'an activation puts its approval''s gross amount on sale' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_amount';
    END IF;
    -- The activator: an active owner, through one of that owner's existing sessions, never used for an approval (P5-1).
    SELECT role::text AS role, active INTO activator FROM public.users WHERE id = NEW.activated_by_id;
    IF NOT FOUND OR activator.active IS NOT TRUE OR activator.role IS DISTINCT FROM 'owner' THEN
      RAISE EXCEPTION 'an activation needs an active owner' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_activator';
    END IF;
    PERFORM 1 FROM public.users_sessions
      WHERE _parent_id = NEW.activated_by_id AND encode(sha256(convert_to(id, 'UTF8')), 'hex') = NEW.auth_session_ref AND created_at = NEW.auth_signed_in_at;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an activation needs one of its activator''s sessions' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_session';
    END IF;
    PERFORM 1 FROM public.calculated_price_approvals WHERE auth_session_ref = NEW.auth_session_ref;
    IF FOUND THEN
      RAISE EXCEPTION 'a session that approved cannot also activate' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_session';
    END IF;
    RETURN NEW;
  END $$;
  CREATE FUNCTION djs_calc_activation_no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'calculated-price activations cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_activation_guard';
  END $$;
  CREATE TRIGGER djs_calc_activation_guard BEFORE INSERT OR UPDATE OR DELETE ON calculated_price_activations FOR EACH ROW EXECUTE FUNCTION djs_calc_activation_guard();
  CREATE TRIGGER djs_calc_activation_truncate BEFORE TRUNCATE ON calculated_price_activations FOR EACH STATEMENT EXECUTE FUNCTION djs_calc_activation_no_truncate();

  -- 3. Product rows and versions (I-1, I-4). A row whose method is calculated names an activation of the same product,
  --    with the same whole amount, in USD. When the main row goes on sale with a calculated price (published now, and not
  --    already published with this activation: P5-6), the activation's approval must be valid on every binding at that
  --    moment, its selling facts those of the row being replaced. Methods are compared as text: the enum value was added in
  --    this transaction (P5-TV1 (a)).
  CREATE FUNCTION djs_calc_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    method text;
    amount numeric;
    activation_ref integer;
    parent integer;
    code text;
    activation record;
    approval record;
    draft record;
    quote record;
    quote_found boolean;
    setting record;
    review_ids bigint[];
    live_reviews integer;
  BEGIN
    IF TG_TABLE_NAME = 'jewelry_products' THEN
      method := NEW.pricing_method::text; amount := NEW.calculated_price_minor; activation_ref := NEW.calculated_activation_id; parent := NEW.id; code := NEW.currency::text;
    ELSE
      method := NEW.version_pricing_method::text; amount := NEW.version_calculated_price_minor; activation_ref := NEW.version_calculated_activation_id; parent := NEW.parent_id; code := NEW.version_currency::text;
    END IF;
    IF method IS DISTINCT FROM 'calculated' THEN
      RETURN NEW;
    END IF;
    IF amount IS NULL OR amount < 1 OR amount > 9007199254740991 OR amount <> trunc(amount) OR activation_ref IS NULL OR code IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION 'a calculated price needs a whole USD amount and its activation' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_guard';
    END IF;
    -- Immutable: read without a lock (the runtime role has no UPDATE on activations).
    SELECT product_id, approval_id, amount_minor INTO activation FROM public.calculated_price_activations WHERE id = activation_ref;
    IF NOT FOUND OR activation.product_id IS DISTINCT FROM parent OR activation.amount_minor IS DISTINCT FROM amount THEN
      RAISE EXCEPTION 'a calculated price must be its activation''s, for this product' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_guard';
    END IF;
    -- Versions are drafts or snapshots: only the main row puts a price on sale. (Nested: a version row has no _status.)
    IF TG_TABLE_NAME <> 'jewelry_products' THEN
      RETURN NEW;
    END IF;
    IF NEW._status::text IS DISTINCT FROM 'published' THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
      -- Payload publishes with INSERT ... ON CONFLICT (id) DO UPDATE, which fires BEFORE INSERT first and then, on the
      -- conflict, BEFORE UPDATE with the stored row as OLD: an existing row is checked there. Only a new row is refused.
      IF EXISTS (SELECT 1 FROM public.jewelry_products WHERE id = NEW.id) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'a product cannot be created on sale with a calculated price' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    IF OLD._status::text IS NOT DISTINCT FROM 'published' AND OLD.pricing_method::text IS NOT DISTINCT FROM 'calculated'
       AND OLD.calculated_activation_id IS NOT DISTINCT FROM NEW.calculated_activation_id AND OLD.calculated_price_minor IS NOT DISTINCT FROM NEW.calculated_price_minor THEN
      -- A content re-publication while this activation is already on sale: not a new price on sale (P5-6).
      RETURN NEW;
    END IF;
    SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
    IF NOT FOUND OR setting.currency IS DISTINCT FROM 'USD' THEN
      RAISE EXCEPTION 'a calculated price goes on sale only in a USD store' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    SELECT product_id, draft_id, draft_revision, calculation_digest, gold_quote_id, quote_karat::text AS karat, quote_revision, quote_usd_per_gram,
           overlap_review_ids, selling_status, selling_pricing_method, selling_price_minor, selling_custom_price_minor, selling_calculated_price_minor, selling_currency
      INTO approval FROM public.calculated_price_approvals WHERE id = activation.approval_id;
    IF NOT FOUND OR approval.product_id IS DISTINCT FROM parent THEN
      RAISE EXCEPTION 'a calculated price needs its approval' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    SELECT karat::text AS karat, revision, usd_per_gram, superseded_at INTO quote FROM public.gold_quotes WHERE id = approval.gold_quote_id FOR SHARE;
    quote_found := FOUND;
    SELECT product_id, revision, calculation_digest, superseded_at, gold_quote_id, quote_revision, quote_usd_per_gram, karat::text AS karat
      INTO draft FROM public.calculated_price_drafts WHERE id = approval.draft_id FOR SHARE;
    IF NOT FOUND OR draft.superseded_at IS NOT NULL OR draft.product_id IS DISTINCT FROM parent
       OR draft.revision <> approval.draft_revision OR draft.calculation_digest <> approval.calculation_digest
       OR draft.gold_quote_id IS DISTINCT FROM approval.gold_quote_id OR draft.karat <> approval.karat
       OR draft.quote_revision <> approval.quote_revision OR draft.quote_usd_per_gram <> approval.quote_usd_per_gram
       OR NOT quote_found OR quote.superseded_at IS NOT NULL OR quote.karat <> approval.karat
       OR quote.revision <> approval.quote_revision OR quote.usd_per_gram <> approval.quote_usd_per_gram THEN
      RAISE EXCEPTION 'a calculated price goes on sale only while its draft and gold quote are current' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    review_ids := ARRAY(SELECT (element.value #>> '{}')::bigint FROM jsonb_array_elements(approval.overlap_review_ids) AS element(value));
    PERFORM 1 FROM public.calculated_price_overlap_reviews WHERE id = ANY (review_ids) ORDER BY id FOR SHARE;
    SELECT count(*) INTO live_reviews FROM public.calculated_price_overlap_reviews
     WHERE id = ANY (review_ids) AND draft_id = approval.draft_id AND superseded_at IS NULL;
    PERFORM 1 FROM public.calculated_price_approvals WHERE id = activation.approval_id AND superseded_at IS NULL FOR SHARE;
    IF NOT FOUND OR live_reviews <> cardinality(review_ids) THEN
      RAISE EXCEPTION 'a calculated price goes on sale only while its approval and reviews are live' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    IF approval.selling_status IS DISTINCT FROM OLD._status::text OR approval.selling_pricing_method IS DISTINCT FROM OLD.pricing_method::text
       OR approval.selling_price_minor IS DISTINCT FROM OLD.price_minor OR approval.selling_custom_price_minor IS DISTINCT FROM OLD.custom_price_minor
       OR approval.selling_calculated_price_minor IS DISTINCT FROM OLD.calculated_price_minor OR approval.selling_currency IS DISTINCT FROM OLD.currency::text THEN
      RAISE EXCEPTION 'a calculated price goes on sale only in place of the price its approval left in place' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_price_publish';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER djs_calc_price_guard_product BEFORE INSERT OR UPDATE ON jewelry_products FOR EACH ROW EXECUTE FUNCTION djs_calc_price_guard();
  CREATE TRIGGER djs_calc_price_guard_version BEFORE INSERT OR UPDATE ON _jewelry_products_v FOR EACH ROW EXECUTE FUNCTION djs_calc_price_guard();

  -- 4. The V2-07/V2-08B currency guards count a calculated amount as a priced record, checked like the others.
  CREATE OR REPLACE FUNCTION djs_currency_setting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'currency setting cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard'; END IF;
    IF TG_OP = 'UPDATE' AND NEW.currency IS DISTINCT FROM OLD.currency AND
      (EXISTS (SELECT 1 FROM public.jewelry_products WHERE price_minor IS NOT NULL OR custom_price_minor IS NOT NULL OR calculated_price_minor IS NOT NULL) OR
       EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_price_minor IS NOT NULL OR version_custom_price_minor IS NOT NULL OR version_calculated_price_minor IS NOT NULL)) THEN
      RAISE EXCEPTION 'priced records exist' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
    END IF;
    RETURN NEW;
  END $$;
  CREATE OR REPLACE FUNCTION djs_currency_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE setting text; amount numeric; custom numeric; calculated numeric; code text;
  BEGIN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    SELECT currency::text INTO STRICT setting FROM public.store_currency WHERE id = 1;
    IF TG_TABLE_NAME = 'jewelry_products' THEN amount := NEW.price_minor; custom := NEW.custom_price_minor; calculated := NEW.calculated_price_minor; code := NEW.currency::text;
    ELSE amount := NEW.version_price_minor; custom := NEW.version_custom_price_minor; calculated := NEW.version_calculated_price_minor; code := NEW.version_currency::text; END IF;
    IF (amount IS NOT NULL AND (amount <= 0 OR amount <> trunc(amount) OR amount > 9007199254740991)) OR
       (custom IS NOT NULL AND (custom <= 0 OR custom <> trunc(custom) OR custom > 9007199254740991)) OR
       (calculated IS NOT NULL AND (calculated <= 0 OR calculated <> trunc(calculated) OR calculated > 9007199254740991)) OR
       ((amount IS NOT NULL OR custom IS NOT NULL OR calculated IS NOT NULL) AND (code IS NULL OR code <> setting)) THEN
      RAISE EXCEPTION 'invalid price snapshot' USING ERRCODE = '23514', CONSTRAINT = 'djs_currency_guard';
    END IF;
    RETURN NEW;
  END $$;

  -- 5. The 4B-2 approval binding, extended additively for a product that already sells a calculated price (P5-8):
  --    the method value, and the main row's calculated amount as a sixth raw fact. The 4B-2 guard is unchanged; this
  --    trigger runs after it (trigger names sort alphabetically) and refuses with the same constraint name.
  ALTER TABLE calculated_price_approvals DROP CONSTRAINT calculated_price_approvals_values_check;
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
    AND (selling_pricing_method IS NULL OR selling_pricing_method IN ('fixed', 'custom', 'calculated'))
    AND (selling_currency IS NULL OR selling_currency IN ('EUR', 'USD', 'AED', 'DZD'))
    AND (selling_price_minor IS NULL OR selling_price_minor = trunc(selling_price_minor))
    AND (selling_custom_price_minor IS NULL OR selling_custom_price_minor = trunc(selling_custom_price_minor))
    AND (selling_calculated_price_minor IS NULL OR selling_calculated_price_minor = trunc(selling_calculated_price_minor))
    AND statement_version ~ '^[a-z0-9][a-z0-9.-]{0,63}$'
    AND statement_digest ~ '^[0-9a-f]{64}$'
    AND auth_session_ref ~ '^[0-9a-f]{64}$');
  CREATE FUNCTION djs_calc_approval_selling_calculated() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    product record;
  BEGIN
    SELECT calculated_price_minor INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
    IF NOT FOUND OR product.calculated_price_minor IS DISTINCT FROM NEW.selling_calculated_price_minor THEN
      RAISE EXCEPTION 'an approval must bind the product''s calculated selling price' USING ERRCODE = '23514', CONSTRAINT = 'djs_calc_approval_selling';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER djs_calc_approval_selling_calculated BEFORE INSERT ON calculated_price_approvals FOR EACH ROW EXECUTE FUNCTION djs_calc_approval_selling_calculated();
  `)
}

/**
 * Refuses while any activation history exists; otherwise restores the approval check as 20261106_162615 created it and
 * the currency guards as 20261101_020000 created them.
 */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE calculated_price_activations, calculated_price_approvals, jewelry_products, _jewelry_products_v, store_currency IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.calculated_price_activations)
       OR EXISTS (SELECT 1 FROM public.jewelry_products WHERE pricing_method::text = 'calculated' OR calculated_price_minor IS NOT NULL OR calculated_activation_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public._jewelry_products_v WHERE version_pricing_method::text = 'calculated' OR version_calculated_price_minor IS NOT NULL OR version_calculated_activation_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.calculated_price_approvals WHERE selling_pricing_method = 'calculated' OR selling_calculated_price_minor IS NOT NULL) THEN
      RAISE EXCEPTION 'V2-09 Phase 5 rollback refused: calculated-price activation history exists';
    END IF;
  END $$;
  DROP TRIGGER djs_calc_price_guard_product ON jewelry_products;
  DROP TRIGGER djs_calc_price_guard_version ON _jewelry_products_v;
  DROP FUNCTION djs_calc_price_guard();
  DROP TRIGGER djs_calc_activation_truncate ON calculated_price_activations;
  DROP TRIGGER djs_calc_activation_guard ON calculated_price_activations;
  DROP FUNCTION djs_calc_activation_no_truncate();
  DROP FUNCTION djs_calc_activation_guard();
  DROP TRIGGER djs_calc_approval_selling_calculated ON calculated_price_approvals;
  DROP FUNCTION djs_calc_approval_selling_calculated();
  -- The 4B-2 approval check, as 20261106_162615 created it.
  ALTER TABLE calculated_price_approvals DROP CONSTRAINT calculated_price_approvals_values_check;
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
  -- The V2-08B currency guards, as 20261101_020000 created them.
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
  -- Payload's generated rollback, ordered so the foreign keys go before the table they reference.
  ALTER TABLE "jewelry_products" DROP CONSTRAINT "jewelry_products_calculated_activation_id_calculated_price_activations_id_fk";
  ALTER TABLE "_jewelry_products_v" DROP CONSTRAINT "_jewelry_products_v_version_calculated_activation_id_calculated_price_activations_id_fk";
  DROP INDEX "jewelry_products_calculated_activation_idx";
  DROP INDEX "_jewelry_products_v_version_version_calculated_activatio_idx";
  ALTER TABLE "jewelry_products" DROP COLUMN "calculated_price_minor";
  ALTER TABLE "jewelry_products" DROP COLUMN "calculated_activation_id";
  ALTER TABLE "_jewelry_products_v" DROP COLUMN "version_calculated_price_minor";
  ALTER TABLE "_jewelry_products_v" DROP COLUMN "version_calculated_activation_id";
  ALTER TABLE "calculated_price_approvals" DROP COLUMN "selling_calculated_price_minor";
  DROP TABLE "calculated_price_activations";
  ALTER TABLE "jewelry_products" ALTER COLUMN "pricing_method" SET DATA TYPE text;
  ALTER TABLE "jewelry_products" ALTER COLUMN "pricing_method" SET DEFAULT 'fixed'::text;
  DROP TYPE "public"."enum_jewelry_products_pricing_method";
  CREATE TYPE "public"."enum_jewelry_products_pricing_method" AS ENUM('fixed', 'custom');
  ALTER TABLE "jewelry_products" ALTER COLUMN "pricing_method" SET DEFAULT 'fixed'::"public"."enum_jewelry_products_pricing_method";
  ALTER TABLE "jewelry_products" ALTER COLUMN "pricing_method" SET DATA TYPE "public"."enum_jewelry_products_pricing_method" USING "pricing_method"::"public"."enum_jewelry_products_pricing_method";
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_pricing_method" SET DATA TYPE text;
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_pricing_method" SET DEFAULT 'fixed'::text;
  DROP TYPE "public"."enum__jewelry_products_v_version_pricing_method";
  CREATE TYPE "public"."enum__jewelry_products_v_version_pricing_method" AS ENUM('fixed', 'custom');
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_pricing_method" SET DEFAULT 'fixed'::"public"."enum__jewelry_products_v_version_pricing_method";
  ALTER TABLE "_jewelry_products_v" ALTER COLUMN "version_pricing_method" SET DATA TYPE "public"."enum__jewelry_products_v_version_pricing_method" USING "version_pricing_method"::"public"."enum__jewelry_products_v_version_pricing_method";
  `)
}
