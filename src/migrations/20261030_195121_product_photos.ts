import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "jewelry_products_images" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"media_id" integer,
  	"alt_fr" varchar,
  	"alt_ar" varchar
  );
  
  CREATE TABLE "_jewelry_products_v_version_images" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"media_id" integer,
  	"alt_fr" varchar,
  	"alt_ar" varchar,
  	"_uuid" varchar
  );
  
  ALTER TABLE "jewelry_media" ALTER COLUMN "alt_fr" DROP NOT NULL;
  ALTER TABLE "jewelry_media" ALTER COLUMN "alt_ar" DROP NOT NULL;
  ALTER TABLE "jewelry_media" ADD COLUMN "owner_product_id" integer;
  ALTER TABLE "jewelry_products_images" ADD CONSTRAINT "jewelry_products_images_media_id_jewelry_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."jewelry_media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "jewelry_products_images" ADD CONSTRAINT "jewelry_products_images_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."jewelry_products"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v_version_images" ADD CONSTRAINT "_jewelry_products_v_version_images_media_id_jewelry_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."jewelry_media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v_version_images" ADD CONSTRAINT "_jewelry_products_v_version_images_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_jewelry_products_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "jewelry_products_images_order_idx" ON "jewelry_products_images" USING btree ("_order");
  CREATE INDEX "jewelry_products_images_parent_id_idx" ON "jewelry_products_images" USING btree ("_parent_id");
  CREATE INDEX "jewelry_products_images_media_idx" ON "jewelry_products_images" USING btree ("media_id");
  CREATE INDEX "_jewelry_products_v_version_images_order_idx" ON "_jewelry_products_v_version_images" USING btree ("_order");
  CREATE INDEX "_jewelry_products_v_version_images_parent_id_idx" ON "_jewelry_products_v_version_images" USING btree ("_parent_id");
  CREATE INDEX "_jewelry_products_v_version_images_media_idx" ON "_jewelry_products_v_version_images" USING btree ("media_id");
  ALTER TABLE "jewelry_media" ADD CONSTRAINT "jewelry_media_owner_product_id_jewelry_products_id_fk" FOREIGN KEY ("owner_product_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "jewelry_media_owner_product_idx" ON "jewelry_media" USING btree ("owner_product_id");`)

  // Each existing primary photo becomes the first photo row, on main rows and on
  // every retained version. Ids are derived, so a rerun adds nothing. It touches no
  // timestamp, status, text, price or file. A photo used by several products keeps no
  // owner, and stays as it is for review.
  await db.execute(sql`
  INSERT INTO "jewelry_products_images" ("_order", "_parent_id", "id", "media_id", "alt_fr", "alt_ar")
  SELECT 1, p."id", substr(md5('jewelry_products_images:' || p."id"), 1, 24), p."primary_media_id", m."alt_fr", m."alt_ar"
  FROM "jewelry_products" p JOIN "jewelry_media" m ON m."id" = p."primary_media_id"
  WHERE NOT EXISTS (SELECT 1 FROM "jewelry_products_images" i WHERE i."_parent_id" = p."id");

  INSERT INTO "_jewelry_products_v_version_images" ("_order", "_parent_id", "_uuid", "media_id", "alt_fr", "alt_ar")
  SELECT 1, v."id", substr(md5('_jewelry_products_v_version_images:' || v."id"), 1, 24), v."version_primary_media_id", m."alt_fr", m."alt_ar"
  FROM "_jewelry_products_v" v JOIN "jewelry_media" m ON m."id" = v."version_primary_media_id"
  WHERE NOT EXISTS (SELECT 1 FROM "_jewelry_products_v_version_images" i WHERE i."_parent_id" = v."id");

  UPDATE "jewelry_media" m SET "owner_product_id" = refs."product"
  FROM (
    SELECT "media", min("product") AS "product" FROM (
      SELECT "primary_media_id" AS "media", "id" AS "product" FROM "jewelry_products" WHERE "primary_media_id" IS NOT NULL
      UNION
      SELECT "version_primary_media_id", "parent_id" FROM "_jewelry_products_v" WHERE "version_primary_media_id" IS NOT NULL AND "parent_id" IS NOT NULL
    ) uses GROUP BY "media" HAVING count(DISTINCT "product") = 1
  ) refs
  WHERE m."id" = refs."media" AND m."owner_product_id" IS NULL;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Refuses rather than lose what the old one-photo model cannot hold. For disposable databases.
  await db.execute(sql`
  DO $guard$
  BEGIN
    IF EXISTS (SELECT 1 FROM "jewelry_media" WHERE "alt_fr" IS NULL OR "alt_ar" IS NULL) THEN
      RAISE EXCEPTION 'Rollback refused: a photo has no description in its media record';
    END IF;
    IF EXISTS (SELECT 1 FROM "jewelry_products_images" WHERE "_order" > 1) OR EXISTS (SELECT 1 FROM "_jewelry_products_v_version_images" WHERE "_order" > 1) THEN
      RAISE EXCEPTION 'Rollback refused: a product has more than one photo';
    END IF;
    IF EXISTS (SELECT 1 FROM "jewelry_products_images" i JOIN "jewelry_media" m ON m."id" = i."media_id" WHERE i."alt_fr" IS DISTINCT FROM m."alt_fr" OR i."alt_ar" IS DISTINCT FROM m."alt_ar")
      OR EXISTS (SELECT 1 FROM "_jewelry_products_v_version_images" i JOIN "jewelry_media" m ON m."id" = i."media_id" WHERE i."alt_fr" IS DISTINCT FROM m."alt_fr" OR i."alt_ar" IS DISTINCT FROM m."alt_ar") THEN
      RAISE EXCEPTION 'Rollback refused: a photo description differs from its media record';
    END IF;
  END
  $guard$;`)
  await db.execute(sql`
   ALTER TABLE "jewelry_products_images" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_jewelry_products_v_version_images" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "jewelry_products_images" CASCADE;
  DROP TABLE "_jewelry_products_v_version_images" CASCADE;
  ALTER TABLE "jewelry_media" DROP CONSTRAINT "jewelry_media_owner_product_id_jewelry_products_id_fk";
  
  DROP INDEX "jewelry_media_owner_product_idx";
  ALTER TABLE "jewelry_media" ALTER COLUMN "alt_fr" SET NOT NULL;
  ALTER TABLE "jewelry_media" ALTER COLUMN "alt_ar" SET NOT NULL;
  ALTER TABLE "jewelry_media" DROP COLUMN "owner_product_id";`)
}
