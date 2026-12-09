CREATE TABLE "access_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"artifact_id" text NOT NULL,
	"version" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text,
	"link_id" text,
	"via" text NOT NULL,
	"viewer_key" text NOT NULL,
	"bucket" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "last_viewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_log" ADD CONSTRAINT "access_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_log_dedup_idx" ON "access_log" USING btree ("artifact_id","viewer_key","bucket");--> statement-breakpoint
CREATE INDEX "access_log_artifact_at_idx" ON "access_log" USING btree ("artifact_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "access_log_at_idx" ON "access_log" USING btree ("at");--> statement-breakpoint
-- Artifacts that exist when the access log starts count as opened now, so cleanup of unused artifacts starts from here.
UPDATE "artifacts" SET "last_viewed_at" = now();
