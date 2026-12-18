// The store settings table.
//
// One singleton row holds the five public values the owner edits in « Paramètres »: the store's name in French and
// Arabic, its WhatsApp number, its enquiry e-mail and its appointment link, with a revision that a save compares and
// increments. Public storefront information only, never a secret.
//
// - The CHECK constraints are the stored form of src/domain/store-settings.ts (`STORED_PATTERNS`, compared character
//   for character by its unit test): every writer meets them, the reviewed definer
//   (database/v3/profile/13-096-store-settings.sql) included.
// - The row is created here with the values of src/data/store.ts: the name « Maison Ondaine », every contact not
//   configured (NULL). Applying this migration changes nothing visible.
// - No trigger (the schema security baseline's trigger list is unchanged), no sequence (the id is fixed at 1), no enum.
// - Writes: the Manager's staged login holds no privilege on this table here; 096 grants it SELECT and the definer's
//   owner the UPDATE it needs. A database where the Manager's role owns the tables (the legacy test profile) writes the
//   row directly (src/server/modules/store/settings-write.ts).
// - `down` drops the table only while it holds exactly the row created here, never saved since: id 1, those defaults,
//   revision 1 and updated_at equal to created_at. A row that was saved and then set back to the default values keeps
//   its advanced revision and later updated_at, and is refused, as is a missing row or a second one:
//   it never discards the owner's settings or their history.
//
// Not in Payload's schema: no drizzle snapshot (.json) is written.
import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TABLE public.store_settings (
    id integer NOT NULL,
    name_fr text NOT NULL,
    name_ar text,
    whatsapp text,
    enquiry_email text,
    appointment_url text,
    revision integer DEFAULT 1 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_settings_pkey PRIMARY KEY (id),
    CONSTRAINT store_settings_singleton CHECK (id = 1),
    CONSTRAINT store_settings_revision CHECK (revision >= 1),
    CONSTRAINT store_settings_name_fr CHECK (char_length(name_fr) BETWEEN 1 AND 40 AND name_fr = btrim(name_fr)
      AND name_fr !~ '[\\u0001-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]'),
    CONSTRAINT store_settings_name_ar CHECK (name_ar IS NULL OR (char_length(name_ar) BETWEEN 1 AND 40 AND name_ar = btrim(name_ar)
      AND name_ar !~ '[\\u0001-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]')),
    CONSTRAINT store_settings_whatsapp CHECK (whatsapp IS NULL OR whatsapp ~ '^\\+[1-9][0-9]{7,14}$'),
    CONSTRAINT store_settings_enquiry_email CHECK (enquiry_email IS NULL OR (char_length(enquiry_email) <= 254
      AND char_length(split_part(enquiry_email, '@', 1)) <= 64
      AND enquiry_email ~ '^[A-Za-z0-9_%+-]+(?:\\.[A-Za-z0-9_%+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}$')),
    CONSTRAINT store_settings_appointment_url CHECK (appointment_url IS NULL OR (char_length(appointment_url) <= 500
      AND appointment_url ~ '^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})(?::[0-9]{1,5})?/[!-~]*$'))
  );
  INSERT INTO public.store_settings (id, name_fr) VALUES (1, 'Maison Ondaine');
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE public.store_settings IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF (SELECT count(*) FROM public.store_settings) <> 1 OR NOT EXISTS (SELECT 1 FROM public.store_settings WHERE id = 1 AND name_fr = 'Maison Ondaine'
      AND name_ar IS NULL AND whatsapp IS NULL AND enquiry_email IS NULL AND appointment_url IS NULL AND revision = 1 AND updated_at = created_at) THEN
      RAISE EXCEPTION 'M8 rollback refused: the store settings are not the original unsaved row';
    END IF;
  END $$;
  DROP TABLE public.store_settings;
  `)
}
