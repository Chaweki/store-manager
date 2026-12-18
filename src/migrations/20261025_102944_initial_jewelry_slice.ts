import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."_locales" AS ENUM('fr', 'ar');
  CREATE TYPE "public"."enum_users_role" AS ENUM('owner');
  CREATE TYPE "public"."enum_jewelry_collections_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__jewelry_collections_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__jewelry_collections_v_published_locale" AS ENUM('fr', 'ar');
  CREATE TYPE "public"."enum_jewelry_scenes_scene_key" AS ENUM('new-arrivals', 'rings', 'necklaces', 'bracelets', 'promotions');
  CREATE TYPE "public"."enum_jewelry_products_currency" AS ENUM('EUR');
  CREATE TYPE "public"."enum_jewelry_products_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__jewelry_products_v_version_currency" AS ENUM('EUR');
  CREATE TYPE "public"."enum__jewelry_products_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__jewelry_products_v_published_locale" AS ENUM('fr', 'ar');
  CREATE TABLE "users_sessions" (
	"_order" integer NOT NULL,
	"_parent_id" integer NOT NULL,
	"id" varchar PRIMARY KEY NOT NULL,
	"created_at" timestamp(3) with time zone,
	"expires_at" timestamp(3) with time zone NOT NULL
  );

  CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"role" "enum_users_role" DEFAULT 'owner' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"email" varchar NOT NULL,
	"reset_password_token" varchar,
	"reset_password_expiration" timestamp(3) with time zone,
	"salt" varchar,
	"hash" varchar,
	"reset_password_requested_at" timestamp(3) with time zone,
	"login_attempts" numeric DEFAULT 0,
	"lock_until" timestamp(3) with time zone
  );

  CREATE TABLE "jewelry_collections" (
	"id" serial PRIMARY KEY NOT NULL,
	"stable_id" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_jewelry_collections_status" DEFAULT 'draft'
  );

  CREATE TABLE "jewelry_collections_locales" (
	"name" varchar,
	"id" serial PRIMARY KEY NOT NULL,
	"_locale" "_locales" NOT NULL,
	"_parent_id" integer NOT NULL
  );

  CREATE TABLE "_jewelry_collections_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_stable_id" varchar,
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__jewelry_collections_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"snapshot" boolean,
	"published_locale" "enum__jewelry_collections_v_published_locale",
	"latest" boolean
  );

  CREATE TABLE "_jewelry_collections_v_locales" (
	"version_name" varchar,
	"id" serial PRIMARY KEY NOT NULL,
	"_locale" "_locales" NOT NULL,
	"_parent_id" integer NOT NULL
  );

  CREATE TABLE "jewelry_scenes" (
	"id" serial PRIMARY KEY NOT NULL,
	"stable_id" varchar NOT NULL,
	"scene_key" "enum_jewelry_scenes_scene_key" NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "jewelry_scenes_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"jewelry_products_id" integer
  );

  CREATE TABLE "jewelry_products" (
	"id" serial PRIMARY KEY NOT NULL,
	"stable_id" varchar,
	"slug" varchar,
	"collection_id" integer,
	"scene_id" integer,
	"scene_order" numeric DEFAULT 0,
	"primary_media_id" integer,
	"price_minor" numeric,
	"currency" "enum_jewelry_products_currency" DEFAULT 'EUR',
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"_status" "enum_jewelry_products_status" DEFAULT 'draft'
  );

  CREATE TABLE "jewelry_products_locales" (
	"name" varchar,
	"description" varchar,
	"id" serial PRIMARY KEY NOT NULL,
	"_locale" "_locales" NOT NULL,
	"_parent_id" integer NOT NULL
  );

  CREATE TABLE "_jewelry_products_v" (
	"id" serial PRIMARY KEY NOT NULL,
	"parent_id" integer,
	"version_stable_id" varchar,
	"version_slug" varchar,
	"version_collection_id" integer,
	"version_scene_id" integer,
	"version_scene_order" numeric DEFAULT 0,
	"version_primary_media_id" integer,
	"version_price_minor" numeric,
	"version_currency" "enum__jewelry_products_v_version_currency" DEFAULT 'EUR',
	"version_updated_at" timestamp(3) with time zone,
	"version_created_at" timestamp(3) with time zone,
	"version__status" "enum__jewelry_products_v_version_status" DEFAULT 'draft',
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"snapshot" boolean,
	"published_locale" "enum__jewelry_products_v_published_locale",
	"latest" boolean
  );

  CREATE TABLE "_jewelry_products_v_locales" (
	"version_name" varchar,
	"version_description" varchar,
	"id" serial PRIMARY KEY NOT NULL,
	"_locale" "_locales" NOT NULL,
	"_parent_id" integer NOT NULL
  );

  CREATE TABLE "jewelry_media" (
	"id" serial PRIMARY KEY NOT NULL,
	"alt_fr" varchar NOT NULL,
	"alt_ar" varchar NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"url" varchar,
	"thumbnail_u_r_l" varchar,
	"filename" varchar,
	"mime_type" varchar,
	"filesize" numeric,
	"width" numeric,
	"height" numeric,
	"focal_x" numeric,
	"focal_y" numeric
  );

  CREATE TABLE "payload_kv" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" varchar NOT NULL,
	"data" jsonb NOT NULL
  );

  CREATE TABLE "payload_locked_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"global_slug" varchar,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "payload_locked_documents_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"users_id" integer,
	"jewelry_collections_id" integer,
	"jewelry_scenes_id" integer,
	"jewelry_products_id" integer,
	"jewelry_media_id" integer
  );

  CREATE TABLE "payload_preferences" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" varchar,
	"value" jsonb,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "payload_preferences_rels" (
	"id" serial PRIMARY KEY NOT NULL,
	"order" integer,
	"parent_id" integer NOT NULL,
	"path" varchar NOT NULL,
	"users_id" integer
  );

  CREATE TABLE "payload_migrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar,
	"batch" numeric,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "jewelry_collections_locales" ADD CONSTRAINT "jewelry_collections_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."jewelry_collections"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_jewelry_collections_v" ADD CONSTRAINT "_jewelry_collections_v_parent_id_jewelry_collections_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."jewelry_collections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_collections_v_locales" ADD CONSTRAINT "_jewelry_collections_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_jewelry_collections_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "jewelry_scenes_rels" ADD CONSTRAINT "jewelry_scenes_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."jewelry_scenes"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "jewelry_scenes_rels" ADD CONSTRAINT "jewelry_scenes_rels_jewelry_products_fk" FOREIGN KEY ("jewelry_products_id") REFERENCES "public"."jewelry_products"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "jewelry_products" ADD CONSTRAINT "jewelry_products_collection_id_jewelry_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."jewelry_collections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "jewelry_products" ADD CONSTRAINT "jewelry_products_scene_id_jewelry_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."jewelry_scenes"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "jewelry_products" ADD CONSTRAINT "jewelry_products_primary_media_id_jewelry_media_id_fk" FOREIGN KEY ("primary_media_id") REFERENCES "public"."jewelry_media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "jewelry_products_locales" ADD CONSTRAINT "jewelry_products_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."jewelry_products"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v" ADD CONSTRAINT "_jewelry_products_v_parent_id_jewelry_products_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."jewelry_products"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v" ADD CONSTRAINT "_jewelry_products_v_version_collection_id_jewelry_collections_id_fk" FOREIGN KEY ("version_collection_id") REFERENCES "public"."jewelry_collections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v" ADD CONSTRAINT "_jewelry_products_v_version_scene_id_jewelry_scenes_id_fk" FOREIGN KEY ("version_scene_id") REFERENCES "public"."jewelry_scenes"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v" ADD CONSTRAINT "_jewelry_products_v_version_primary_media_id_jewelry_media_id_fk" FOREIGN KEY ("version_primary_media_id") REFERENCES "public"."jewelry_media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_jewelry_products_v_locales" ADD CONSTRAINT "_jewelry_products_v_locales_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_jewelry_products_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_jewelry_collections_fk" FOREIGN KEY ("jewelry_collections_id") REFERENCES "public"."jewelry_collections"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_jewelry_scenes_fk" FOREIGN KEY ("jewelry_scenes_id") REFERENCES "public"."jewelry_scenes"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_jewelry_products_fk" FOREIGN KEY ("jewelry_products_id") REFERENCES "public"."jewelry_products"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_jewelry_media_fk" FOREIGN KEY ("jewelry_media_id") REFERENCES "public"."jewelry_media"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
  CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
  CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
  CREATE UNIQUE INDEX "jewelry_collections_stable_id_idx" ON "jewelry_collections" USING btree ("stable_id");
  CREATE INDEX "jewelry_collections_updated_at_idx" ON "jewelry_collections" USING btree ("updated_at");
  CREATE INDEX "jewelry_collections_created_at_idx" ON "jewelry_collections" USING btree ("created_at");
  CREATE INDEX "jewelry_collections__status_idx" ON "jewelry_collections" USING btree ("_status");
  CREATE UNIQUE INDEX "jewelry_collections_locales_locale_parent_id_unique" ON "jewelry_collections_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_jewelry_collections_v_parent_idx" ON "_jewelry_collections_v" USING btree ("parent_id");
  CREATE INDEX "_jewelry_collections_v_version_version_stable_id_idx" ON "_jewelry_collections_v" USING btree ("version_stable_id");
  CREATE INDEX "_jewelry_collections_v_version_version_updated_at_idx" ON "_jewelry_collections_v" USING btree ("version_updated_at");
  CREATE INDEX "_jewelry_collections_v_version_version_created_at_idx" ON "_jewelry_collections_v" USING btree ("version_created_at");
  CREATE INDEX "_jewelry_collections_v_version_version__status_idx" ON "_jewelry_collections_v" USING btree ("version__status");
  CREATE INDEX "_jewelry_collections_v_created_at_idx" ON "_jewelry_collections_v" USING btree ("created_at");
  CREATE INDEX "_jewelry_collections_v_updated_at_idx" ON "_jewelry_collections_v" USING btree ("updated_at");
  CREATE INDEX "_jewelry_collections_v_snapshot_idx" ON "_jewelry_collections_v" USING btree ("snapshot");
  CREATE INDEX "_jewelry_collections_v_published_locale_idx" ON "_jewelry_collections_v" USING btree ("published_locale");
  CREATE INDEX "_jewelry_collections_v_latest_idx" ON "_jewelry_collections_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_jewelry_collections_v_locales_locale_parent_id_unique" ON "_jewelry_collections_v_locales" USING btree ("_locale","_parent_id");
  CREATE UNIQUE INDEX "jewelry_scenes_stable_id_idx" ON "jewelry_scenes" USING btree ("stable_id");
  CREATE UNIQUE INDEX "jewelry_scenes_scene_key_idx" ON "jewelry_scenes" USING btree ("scene_key");
  CREATE INDEX "jewelry_scenes_updated_at_idx" ON "jewelry_scenes" USING btree ("updated_at");
  CREATE INDEX "jewelry_scenes_created_at_idx" ON "jewelry_scenes" USING btree ("created_at");
  CREATE INDEX "jewelry_scenes_rels_order_idx" ON "jewelry_scenes_rels" USING btree ("order");
  CREATE INDEX "jewelry_scenes_rels_parent_idx" ON "jewelry_scenes_rels" USING btree ("parent_id");
  CREATE INDEX "jewelry_scenes_rels_path_idx" ON "jewelry_scenes_rels" USING btree ("path");
  CREATE INDEX "jewelry_scenes_rels_jewelry_products_id_idx" ON "jewelry_scenes_rels" USING btree ("jewelry_products_id");
  CREATE UNIQUE INDEX "jewelry_products_stable_id_idx" ON "jewelry_products" USING btree ("stable_id");
  CREATE UNIQUE INDEX "jewelry_products_slug_idx" ON "jewelry_products" USING btree ("slug");
  CREATE INDEX "jewelry_products_collection_idx" ON "jewelry_products" USING btree ("collection_id");
  CREATE INDEX "jewelry_products_scene_idx" ON "jewelry_products" USING btree ("scene_id");
  CREATE INDEX "jewelry_products_primary_media_idx" ON "jewelry_products" USING btree ("primary_media_id");
  CREATE INDEX "jewelry_products_updated_at_idx" ON "jewelry_products" USING btree ("updated_at");
  CREATE INDEX "jewelry_products_created_at_idx" ON "jewelry_products" USING btree ("created_at");
  CREATE INDEX "jewelry_products__status_idx" ON "jewelry_products" USING btree ("_status");
  CREATE UNIQUE INDEX "jewelry_products_locales_locale_parent_id_unique" ON "jewelry_products_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "_jewelry_products_v_parent_idx" ON "_jewelry_products_v" USING btree ("parent_id");
  CREATE INDEX "_jewelry_products_v_version_version_stable_id_idx" ON "_jewelry_products_v" USING btree ("version_stable_id");
  CREATE INDEX "_jewelry_products_v_version_version_slug_idx" ON "_jewelry_products_v" USING btree ("version_slug");
  CREATE INDEX "_jewelry_products_v_version_version_collection_idx" ON "_jewelry_products_v" USING btree ("version_collection_id");
  CREATE INDEX "_jewelry_products_v_version_version_scene_idx" ON "_jewelry_products_v" USING btree ("version_scene_id");
  CREATE INDEX "_jewelry_products_v_version_version_primary_media_idx" ON "_jewelry_products_v" USING btree ("version_primary_media_id");
  CREATE INDEX "_jewelry_products_v_version_version_updated_at_idx" ON "_jewelry_products_v" USING btree ("version_updated_at");
  CREATE INDEX "_jewelry_products_v_version_version_created_at_idx" ON "_jewelry_products_v" USING btree ("version_created_at");
  CREATE INDEX "_jewelry_products_v_version_version__status_idx" ON "_jewelry_products_v" USING btree ("version__status");
  CREATE INDEX "_jewelry_products_v_created_at_idx" ON "_jewelry_products_v" USING btree ("created_at");
  CREATE INDEX "_jewelry_products_v_updated_at_idx" ON "_jewelry_products_v" USING btree ("updated_at");
  CREATE INDEX "_jewelry_products_v_snapshot_idx" ON "_jewelry_products_v" USING btree ("snapshot");
  CREATE INDEX "_jewelry_products_v_published_locale_idx" ON "_jewelry_products_v" USING btree ("published_locale");
  CREATE INDEX "_jewelry_products_v_latest_idx" ON "_jewelry_products_v" USING btree ("latest");
  CREATE UNIQUE INDEX "_jewelry_products_v_locales_locale_parent_id_unique" ON "_jewelry_products_v_locales" USING btree ("_locale","_parent_id");
  CREATE INDEX "jewelry_media_updated_at_idx" ON "jewelry_media" USING btree ("updated_at");
  CREATE INDEX "jewelry_media_created_at_idx" ON "jewelry_media" USING btree ("created_at");
  CREATE UNIQUE INDEX "jewelry_media_filename_idx" ON "jewelry_media" USING btree ("filename");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_jewelry_collections_id_idx" ON "payload_locked_documents_rels" USING btree ("jewelry_collections_id");
  CREATE INDEX "payload_locked_documents_rels_jewelry_scenes_id_idx" ON "payload_locked_documents_rels" USING btree ("jewelry_scenes_id");
  CREATE INDEX "payload_locked_documents_rels_jewelry_products_id_idx" ON "payload_locked_documents_rels" USING btree ("jewelry_products_id");
  CREATE INDEX "payload_locked_documents_rels_jewelry_media_id_idx" ON "payload_locked_documents_rels" USING btree ("jewelry_media_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_sessions" CASCADE;
  DROP TABLE "users" CASCADE;
  DROP TABLE "jewelry_collections" CASCADE;
  DROP TABLE "jewelry_collections_locales" CASCADE;
  DROP TABLE "_jewelry_collections_v" CASCADE;
  DROP TABLE "_jewelry_collections_v_locales" CASCADE;
  DROP TABLE "jewelry_scenes" CASCADE;
  DROP TABLE "jewelry_scenes_rels" CASCADE;
  DROP TABLE "jewelry_products" CASCADE;
  DROP TABLE "jewelry_products_locales" CASCADE;
  DROP TABLE "_jewelry_products_v" CASCADE;
  DROP TABLE "_jewelry_products_v_locales" CASCADE;
  DROP TABLE "jewelry_media" CASCADE;
  DROP TABLE "payload_kv" CASCADE;
  DROP TABLE "payload_locked_documents" CASCADE;
  DROP TABLE "payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload_preferences" CASCADE;
  DROP TABLE "payload_preferences_rels" CASCADE;
  DROP TABLE "payload_migrations" CASCADE;
  DROP TYPE "public"."_locales";
  DROP TYPE "public"."enum_users_role";
  DROP TYPE "public"."enum_jewelry_collections_status";
  DROP TYPE "public"."enum__jewelry_collections_v_version_status";
  DROP TYPE "public"."enum__jewelry_collections_v_published_locale";
  DROP TYPE "public"."enum_jewelry_scenes_scene_key";
  DROP TYPE "public"."enum_jewelry_products_currency";
  DROP TYPE "public"."enum_jewelry_products_status";
  DROP TYPE "public"."enum__jewelry_products_v_version_currency";
  DROP TYPE "public"."enum__jewelry_products_v_version_status";
  DROP TYPE "public"."enum__jewelry_products_v_published_locale";`)
}
