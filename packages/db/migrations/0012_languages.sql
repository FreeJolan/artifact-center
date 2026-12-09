CREATE TABLE "artifact_languages" (
	"artifact_id" text NOT NULL,
	"lang" text NOT NULL,
	"latest_version" integer NOT NULL,
	"title" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_languages_artifact_id_lang_pk" PRIMARY KEY("artifact_id","lang")
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "lang" text;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "lang" text;--> statement-breakpoint
ALTER TABLE "artifact_languages" ADD CONSTRAINT "artifact_languages_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;