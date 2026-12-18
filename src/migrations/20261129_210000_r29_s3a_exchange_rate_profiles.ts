// Exchange-rate profiles and their hand-entered rate entries: the reference data of the multi-currency pricing engine.
//
// What it creates, and nothing else:
// - the type `enum_exchange_rate_profiles_kind` (four descriptive kinds);
// - the table `exchange_rate_profiles`: a kind, an owner-typed label, its author and DB-owned time, and a deactivation
//   (time, author) set once. Labels are unique among active profiles (rule below);
// - the table `exchange_rates`: one revision chain per (profile, base, quote), « 1 base = rate quote », the rate as
//   canonical text at 10 decimals in (0, 10^9] (the parser `src/domain/exchange-rate.ts`);
// - their append-only guards, the gold quotes' pattern (`20261105_181902_v209_gold_quotes.ts`): no DELETE or TRUNCATE,
//   DB-owned times, supersession once and only inside the successor's transaction, whole-row immutability.
//
// What it does not do:
// - no GRANT, REVOKE, ALTER DEFAULT PRIVILEGES or OWNER TO: the database owner (the installer) owns every object. A
//   fresh database/v3 install gives the Manager SELECT on the two tables through `00-roles.sql` (GRANT SELECT ON ALL
//   TABLES) and nothing else; no login can write them. Writes go through the reviewed definers of profile file 19
//   (`database/v3/profile/19-r29-multi-currency.sql`);
// - no existing table, guard, definer or profile file changes; no row is written (nothing is seeded);
// - no inverse and no cross rate exist in the schema: each (base, quote) pair is its own chain.
//
// The label rule, stated exactly:
// - stored form, as `isStoredProfileLabel` (`src/domain/calculated-price-draft-v2.ts`): NFC, not empty, at most
//   256 UTF-16 code units (code points, plus one per code point above U+FFFF), no character of the Unicode general
//   categories Cc or Cf (listed below as of Unicode 17.0, Node 24.19.0; surrogates cannot occur in PostgreSQL text), and
//   no leading or trailing white space or line terminator as JavaScript's `String.prototype.trim` removes them;
// - uniqueness among active profiles on NFC(lower(label)) with `lower` under the ICU root collation `und-x-icu`
//   (Unicode's default full lowercase mapping, whatever the database's own locale), the key compared byte for byte
//   (COLLATE "C", so ICU never orders the index). This is lowercasing, not Unicode
//   case folding: for example « ß » and « ss » stay distinct, and a final sigma « ς » differs from « σ ». The migration
//   fails, and changes nothing, on a server built without ICU.
//
// Locks (in the pricing chain's lock order: profile → rate entry). A rate insert reads its profile FOR SHARE, so a
// concurrent deactivation waits for it, and the insert is refused once the profile is deactivated. A SECURITY INVOKER
// guard's FOR SHARE needs the inserter to hold UPDATE on a profile column: this migration grants nothing, so only the
// database owner writes; profile file 19 grants the definers' owner (`djs_runtime_pricing`) UPDATE (deactivated_at,
// deactivated_by_id).
//
// Every function states `SET search_path = pg_catalog, pg_temp` and qualifies every relation with `public.`, so profile
// file 15's check (every function of public pinned) and the build test's 21-function scan are unchanged.
//
// `down` refuses while any profile exists (a rate needs one): rolling back never destroys rate history.
//
// Not in Payload's schema: no drizzle snapshot (.json) is written.
import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TYPE public.enum_exchange_rate_profiles_kind AS ENUM ('official', 'supplier', 'market', 'custom');

  CREATE TABLE public.exchange_rate_profiles (
    id serial PRIMARY KEY NOT NULL,
    kind public.enum_exchange_rate_profiles_kind NOT NULL,
    label text NOT NULL,
    created_by_id integer NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    deactivated_at timestamp(3) with time zone,
    deactivated_by_id integer,
    CONSTRAINT exchange_rate_profiles_created_by_id_users_id_fk FOREIGN KEY (created_by_id) REFERENCES public.users (id) ON DELETE RESTRICT,
    CONSTRAINT exchange_rate_profiles_deactivated_by_id_users_id_fk FOREIGN KEY (deactivated_by_id) REFERENCES public.users (id) ON DELETE RESTRICT,
    CONSTRAINT exchange_rate_profiles_deactivation_check CHECK ((deactivated_at IS NULL) = (deactivated_by_id IS NULL)),
    CONSTRAINT exchange_rate_profiles_label_check CHECK (
      label <> ''
      AND label IS NFC NORMALIZED
      AND char_length(label) + char_length(regexp_replace(label, '[^\\U00010000-\\U0010ffff]', '', 'g')) <= 256
      AND label !~ '[\\u0001-\\u001f\\u007f-\\u009f\\u00ad\\u0600-\\u0605\\u061c\\u06dd\\u070f\\u0890\\u0891\\u08e2\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\ufeff\\ufff9-\\ufffb\\U000110bd\\U000110cd\\U00013430-\\U0001343f\\U0001bca0-\\U0001bca3\\U0001d173-\\U0001d17a\\U000e0001\\U000e0020-\\U000e007f]'
      AND label !~ '^[\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
      AND label !~ '[\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]$'
    )
  );
  -- The key is compared byte for byte (COLLATE "C"): only the lowercasing uses ICU, never the index order.
  CREATE UNIQUE INDEX exchange_rate_profiles_active_label_key ON public.exchange_rate_profiles ((normalize(lower(label COLLATE "und-x-icu"), NFC)) COLLATE "C") WHERE deactivated_at IS NULL;
  CREATE INDEX exchange_rate_profiles_created_by_idx ON public.exchange_rate_profiles USING btree (created_by_id);
  CREATE INDEX exchange_rate_profiles_deactivated_by_idx ON public.exchange_rate_profiles USING btree (deactivated_by_id);

  CREATE TABLE public.exchange_rates (
    id serial PRIMARY KEY NOT NULL,
    profile_id integer NOT NULL,
    base_currency public.enum_store_currency_currency NOT NULL,
    quote_currency public.enum_store_currency_currency NOT NULL,
    rate varchar NOT NULL,
    revision integer NOT NULL,
    supersedes_id integer,
    superseded_at timestamp(3) with time zone,
    created_by_id integer NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exchange_rates_profile_id_exchange_rate_profiles_id_fk FOREIGN KEY (profile_id) REFERENCES public.exchange_rate_profiles (id) ON DELETE RESTRICT,
    CONSTRAINT exchange_rates_supersedes_id_exchange_rates_id_fk FOREIGN KEY (supersedes_id) REFERENCES public.exchange_rates (id) ON DELETE RESTRICT,
    CONSTRAINT exchange_rates_created_by_id_users_id_fk FOREIGN KEY (created_by_id) REFERENCES public.users (id) ON DELETE RESTRICT,
    -- base = quote is direct mode, never a rate (checkRatePair, SP-XR-2).
    CONSTRAINT exchange_rates_pair_check CHECK (base_currency <> quote_currency),
    -- Exactly ten decimals, no sign, exponent, space or leading zero; (0, 1000000000] (RATE_SCALE, RATE_MAX_UNITS).
    -- CASE fixes the evaluation order, as for gold quotes.
    CONSTRAINT exchange_rates_rate_check CHECK (CASE WHEN rate ~ '^(0|[1-9][0-9]{0,9})[.][0-9]{10}$' THEN rate::numeric > 0 AND rate::numeric <= 1000000000 ELSE false END),
    CONSTRAINT exchange_rates_revision_check CHECK (revision >= 1),
    CONSTRAINT exchange_rates_chain_check CHECK ((revision = 1) = (supersedes_id IS NULL))
  );
  CREATE UNIQUE INDEX exchange_rates_one_active_per_pair ON public.exchange_rates (profile_id, base_currency, quote_currency) WHERE superseded_at IS NULL;
  CREATE UNIQUE INDEX exchange_rates_pair_revision ON public.exchange_rates (profile_id, base_currency, quote_currency, revision);
  CREATE UNIQUE INDEX exchange_rates_supersedes_once ON public.exchange_rates (supersedes_id) WHERE supersedes_id IS NOT NULL;
  CREATE INDEX exchange_rates_created_by_idx ON public.exchange_rates USING btree (created_by_id);

  CREATE FUNCTION public.djs_rate_profile_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  DECLARE
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'exchange-rate profiles cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_rate_profile_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.deactivated_at IS NOT NULL OR NEW.deactivated_by_id IS NOT NULL THEN
        RAISE EXCEPTION 'a new exchange-rate profile must be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_rate_profile_guard';
      END IF;
      -- The database owns the time: a client can neither backdate nor postdate a profile.
      NEW.created_at := instant;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is deactivating an active profile, once, naming its author (SP-XP-5).
    -- Whole-row comparison, so a column added later is immutable too.
    IF OLD.deactivated_at IS NOT NULL OR NEW.deactivated_at IS NULL OR NEW.deactivated_by_id IS NULL
       OR to_jsonb(NEW) - 'deactivated_at' - 'deactivated_by_id' IS DISTINCT FROM to_jsonb(OLD) - 'deactivated_at' - 'deactivated_by_id' THEN
      RAISE EXCEPTION 'exchange-rate profiles are immutable; only deactivating an active profile, once, is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_rate_profile_guard';
    END IF;
    NEW.deactivated_at := instant;
    RETURN NEW;
  END $$;
  CREATE FUNCTION public.djs_rate_profile_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  BEGIN
    RAISE EXCEPTION 'exchange-rate profiles cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_rate_profile_guard';
  END $$;

  CREATE FUNCTION public.djs_exchange_rate_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  DECLARE
    previous record;
    profile_deactivated_at timestamptz;
    instant timestamptz := now()::timestamp(3) with time zone;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'exchange rates cannot be deleted' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'a new exchange rate must be active' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
      END IF;
      NEW.created_at := instant;
      -- The profile, locked FOR SHARE until this transaction ends: a concurrent deactivation waits (SP-LK-1).
      SELECT p.deactivated_at INTO profile_deactivated_at FROM public.exchange_rate_profiles p WHERE p.id = NEW.profile_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an exchange rate needs an existing profile' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
      END IF;
      IF profile_deactivated_at IS NOT NULL THEN
        RAISE EXCEPTION 'a deactivated profile takes no new exchange rate' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_profile_active';
      END IF;
      IF NEW.supersedes_id IS NULL THEN
        PERFORM 1 FROM public.exchange_rates r
          WHERE r.profile_id = NEW.profile_id AND r.base_currency = NEW.base_currency AND r.quote_currency = NEW.quote_currency;
        IF FOUND THEN
          -- A uniqueness conflict, like the index it anticipates: a concurrent first entry reports the same error.
          RAISE EXCEPTION 'this profile already has a rate for this pair' USING ERRCODE = '23505', CONSTRAINT = 'djs_exchange_rate_first';
        END IF;
      ELSE
        SELECT r.profile_id, r.base_currency, r.quote_currency, r.revision, r.superseded_at, r.created_at INTO previous
          FROM public.exchange_rates r WHERE r.id = NEW.supersedes_id;
        IF NOT FOUND OR previous.profile_id <> NEW.profile_id OR previous.base_currency <> NEW.base_currency
           OR previous.quote_currency <> NEW.quote_currency OR NEW.revision <> previous.revision + 1
           OR previous.superseded_at IS DISTINCT FROM instant OR previous.created_at > instant THEN
          RAISE EXCEPTION 'a replacement must supersede its chain''s active rate in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE: the only change ever allowed is superseding an active rate, once. Whole-row comparison.
    IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
       OR to_jsonb(NEW) - 'superseded_at' IS DISTINCT FROM to_jsonb(OLD) - 'superseded_at' THEN
      RAISE EXCEPTION 'exchange rates are immutable; only superseding the active rate is allowed' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
    END IF;
    NEW.superseded_at := instant;
    RETURN NEW;
  END $$;
  CREATE FUNCTION public.djs_exchange_rate_successor_check() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  BEGIN
    IF NEW.superseded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.exchange_rates r WHERE r.supersedes_id = NEW.id) THEN
      RAISE EXCEPTION 'a superseded exchange rate needs its replacement in the same transaction' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
    END IF;
    RETURN NULL;
  END $$;
  CREATE FUNCTION public.djs_exchange_rate_no_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
  BEGIN
    RAISE EXCEPTION 'exchange rates cannot be truncated' USING ERRCODE = '23514', CONSTRAINT = 'djs_exchange_rate_guard';
  END $$;

  CREATE TRIGGER djs_rate_profile_guard BEFORE INSERT OR UPDATE OR DELETE ON public.exchange_rate_profiles FOR EACH ROW EXECUTE FUNCTION public.djs_rate_profile_guard();
  CREATE TRIGGER djs_rate_profile_truncate BEFORE TRUNCATE ON public.exchange_rate_profiles FOR EACH STATEMENT EXECUTE FUNCTION public.djs_rate_profile_no_truncate();
  CREATE TRIGGER djs_exchange_rate_guard BEFORE INSERT OR UPDATE OR DELETE ON public.exchange_rates FOR EACH ROW EXECUTE FUNCTION public.djs_exchange_rate_guard();
  CREATE CONSTRAINT TRIGGER djs_exchange_rate_successor AFTER UPDATE ON public.exchange_rates DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.djs_exchange_rate_successor_check();
  CREATE TRIGGER djs_exchange_rate_truncate BEFORE TRUNCATE ON public.exchange_rates FOR EACH STATEMENT EXECUTE FUNCTION public.djs_exchange_rate_no_truncate();
  `)
}

/** Refuses while any profile exists: rolling back must never destroy profile or rate history. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE public.exchange_rate_profiles, public.exchange_rates IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM public.exchange_rate_profiles) OR EXISTS (SELECT 1 FROM public.exchange_rates) THEN
      RAISE EXCEPTION 'R29-S3a rollback refused: exchange-rate history exists';
    END IF;
  END $$;
  DROP TRIGGER djs_exchange_rate_truncate ON public.exchange_rates;
  DROP TRIGGER djs_exchange_rate_successor ON public.exchange_rates;
  DROP TRIGGER djs_exchange_rate_guard ON public.exchange_rates;
  DROP TRIGGER djs_rate_profile_truncate ON public.exchange_rate_profiles;
  DROP TRIGGER djs_rate_profile_guard ON public.exchange_rate_profiles;
  DROP FUNCTION public.djs_exchange_rate_no_truncate();
  DROP FUNCTION public.djs_exchange_rate_successor_check();
  DROP FUNCTION public.djs_exchange_rate_guard();
  DROP FUNCTION public.djs_rate_profile_no_truncate();
  DROP FUNCTION public.djs_rate_profile_guard();
  DROP TABLE public.exchange_rates;
  DROP TABLE public.exchange_rate_profiles;
  DROP TYPE public.enum_exchange_rate_profiles_kind;
  `)
}
