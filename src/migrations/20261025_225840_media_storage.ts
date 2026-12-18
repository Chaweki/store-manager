import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "jewelry_media" ADD COLUMN "prefix" varchar DEFAULT '';
  ALTER TABLE "jewelry_media" ADD COLUMN "_objectkey" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM "jewelry_media" WHERE coalesce("prefix", '') <> '' OR coalesce("_objectkey", '') <> '') THEN
      RAISE EXCEPTION 'media rows carry object coordinates; refusing to remove them';
    END IF;
  END $$;
   ALTER TABLE "jewelry_media" DROP COLUMN "prefix";
  ALTER TABLE "jewelry_media" DROP COLUMN "_objectkey";`)
}
