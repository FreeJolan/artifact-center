ALTER TABLE "custom_domains" DROP CONSTRAINT "custom_domains_pkey";--> statement-breakpoint
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_domain_artifact_id_pk" PRIMARY KEY("domain","artifact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_domains_active_idx" ON "custom_domains" USING btree ("domain") WHERE "custom_domains"."status" = 'active';
