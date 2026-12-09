CREATE TABLE "buckets" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"endpoint" text,
	"region" text NOT NULL,
	"bucket" text NOT NULL,
	"force_path_style" boolean DEFAULT false NOT NULL,
	"access_key_id" text NOT NULL,
	"secret_encrypted" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blobs" ADD COLUMN "bucket_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "blobs" DROP CONSTRAINT "blobs_pkey";--> statement-breakpoint
ALTER TABLE "blobs" ADD CONSTRAINT "blobs_bucket_id_sha256_pk" PRIMARY KEY("bucket_id","sha256");--> statement-breakpoint
ALTER TABLE "storage_deletions" ADD COLUMN "bucket_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "bucket_id" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "bucket_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "version_files" ADD COLUMN "bucket_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_bucket_id_buckets_id_fk" FOREIGN KEY ("bucket_id") REFERENCES "public"."buckets"("id") ON DELETE no action ON UPDATE no action;