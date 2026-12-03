CREATE TABLE "ai_action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"client_id" text,
	"thread_id" uuid,
	"configuration_id" uuid,
	"tool" text NOT NULL,
	"args" jsonb,
	"ok" boolean NOT NULL,
	"result" text,
	"error" text,
	"duration_ms" integer NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ai_action_tenant_source_at_idx" ON "ai_action" USING btree ("tenant_id","source","at");