CREATE TABLE "config_model_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"model_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb,
	"changed" text[],
	"definition" jsonb NOT NULL,
	"portal" boolean NOT NULL,
	"portal_pricing" text NOT NULL,
	"saved_by" text,
	"saved_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "config_model_version" ADD CONSTRAINT "config_model_version_model_id_config_model_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."config_model"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "config_model_version_model_version_uq" ON "config_model_version" USING btree ("model_id","version");--> statement-breakpoint
-- Every model saved before versions were kept gets a baseline version 1: what it is now, dated by
-- its last definition change, by nobody known (models.ts' versions procedure names none).
INSERT INTO "config_model_version" ("tenant_id", "model_id", "version", "kind", "definition", "portal", "portal_pricing", "saved_at")
SELECT "tenant_id", "id", 1, 'baseline', "definition", "portal", "portal_pricing", "updated_at" FROM "config_model";
