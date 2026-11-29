-- The CRM (docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md §5.3): its own tables, no column on an app table.
CREATE TABLE "activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"company_id" uuid NOT NULL,
	"person_id" uuid,
	"deal_id" uuid,
	"kind" text NOT NULL,
	"outcome" text,
	"note" text,
	"payload" jsonb,
	"due_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"card_code" text,
	"domain" text,
	"website" text,
	"phone" text,
	"country" text,
	"region" text,
	"cnae" text,
	"employees" text,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"owner_id" text,
	"recontact_at" timestamp with time zone,
	"exclusion_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"step" text NOT NULL,
	"step_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"company_id" uuid NOT NULL,
	"person_id" uuid,
	"assignee_id" text,
	"value" numeric(14, 2),
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deal_configuration" (
	"tenant_id" text NOT NULL,
	"deal_id" uuid NOT NULL,
	"configuration_id" uuid NOT NULL,
	CONSTRAINT "deal_configuration_configuration_id_pk" PRIMARY KEY("configuration_id")
);
--> statement-breakpoint
CREATE TABLE "person" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"email" text,
	"phone" text,
	"linkedin_url" text,
	"how_we_know" text,
	"source" jsonb NOT NULL,
	"channels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notice_sent_at" timestamp with time zone,
	"objected_at" timestamp with time zone,
	"exclusion_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pipeline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_pipeline_id_pipeline_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipeline"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_configuration" ADD CONSTRAINT "deal_configuration_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_configuration" ADD CONSTRAINT "deal_configuration_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_configuration" ADD CONSTRAINT "deal_configuration_configuration_id_configuration_id_fk" FOREIGN KEY ("configuration_id") REFERENCES "public"."configuration"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline" ADD CONSTRAINT "pipeline_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_company_idx" ON "activity" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "activity_deal_idx" ON "activity" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "activity_open_task_idx" ON "activity" USING btree ("tenant_id","due_at") WHERE "activity"."due_at" is not null and "activity"."done_at" is null;--> statement-breakpoint
CREATE INDEX "company_tenant_idx" ON "company" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "company_tenant_card_code_idx" ON "company" USING btree ("tenant_id","card_code") WHERE "company"."card_code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "company_tenant_domain_idx" ON "company" USING btree ("tenant_id","domain") WHERE "company"."domain" is not null;--> statement-breakpoint
CREATE INDEX "deal_tenant_pipeline_step_idx" ON "deal" USING btree ("tenant_id","pipeline_id","step");--> statement-breakpoint
CREATE INDEX "deal_company_idx" ON "deal" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "deal_configuration_deal_idx" ON "deal_configuration" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "person_company_idx" ON "person" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "person_tenant_idx" ON "person" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "pipeline_tenant_idx" ON "pipeline" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_tenant_default_idx" ON "pipeline" USING btree ("tenant_id") WHERE "pipeline"."is_default";--> statement-breakpoint
-- Every workspace made before starts with the seeded deal pipeline (@confire/db/crm SEEDED_STEPS; new ones
-- get it from auth.ts' afterCreateOrganization). Keep the two in step.
INSERT INTO "pipeline" ("tenant_id", "name", "steps", "is_default")
SELECT "id", 'New customers',
  '[{"key":"demo_booked"},{"key":"demo_held","stallDays":50},{"key":"offer_sent","stallDays":50},{"key":"won","outcome":"won"},{"key":"lost","outcome":"lost"}]'::jsonb,
  true
FROM "organization";
