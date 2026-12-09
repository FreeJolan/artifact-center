CREATE TABLE "cleanup_policies" (
	"owner_kind" text NOT NULL,
	"owner_id" text NOT NULL,
	"keep_versions" integer,
	"version_days" integer,
	"unused_days" integer,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cleanup_policies_owner_kind_owner_id_pk" PRIMARY KEY("owner_kind","owner_id")
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "keep" boolean DEFAULT false NOT NULL;