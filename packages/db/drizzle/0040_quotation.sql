CREATE TABLE "quotation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"from_portal" boolean DEFAULT false NOT NULL,
	"draft" jsonb,
	"client_private" boolean DEFAULT false NOT NULL,
	"card_code" text,
	"card_name" text,
	"sales_person_code" integer,
	"doc_num" integer,
	"doc_total" numeric(18, 4),
	"currency" text,
	"step" text NOT NULL,
	"step_at" timestamp with time zone DEFAULT now() NOT NULL,
	"b1_doc_entry" integer,
	"b1_company" text,
	"quoted_at" timestamp with time zone,
	"sap_step_at" date,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotation_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"quotation_id" uuid NOT NULL,
	"configuration_id" uuid,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"kind" text NOT NULL,
	"actor_user_id" text,
	"actor_side" text NOT NULL,
	"visibility" text DEFAULT 'external' NOT NULL,
	"note" text,
	"payload" jsonb,
	"mail_error" text,
	"mailed_to" text[]
);
--> statement-breakpoint
CREATE TABLE "quotation_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"quotation_id" uuid,
	"event_id" uuid,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"uploaded_by" text,
	"visibility" text DEFAULT 'external' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deal_quotation" (
	"tenant_id" text NOT NULL,
	"deal_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	CONSTRAINT "deal_quotation_quotation_id_pk" PRIMARY KEY("quotation_id")
);
--> statement-breakpoint
-- Hand-edited (spec 2026-12-06-quotations-design.md §5.1): no configuration survives the quotation record, and
-- with them go their events, non-logo files, deal links, assistant threads and every notification (no old
-- notification type id survives). The tenant branding logos (configuration_id null) are the only files kept.
DELETE FROM "notification";--> statement-breakpoint
-- Each user's switch-offs follow their type to its quotation id (§5.10); `request.assigned` has none.
DELETE FROM "notification_optout" WHERE "type" = 'request.assigned';--> statement-breakpoint
UPDATE "notification_optout" SET "type" = CASE
  WHEN "type" LIKE 'request.%' THEN 'quotation.' || substr("type", 9)
  ELSE 'quotation.client.' || substr("type", 9) END
WHERE "type" IN ('request.moved', 'request.comment', 'request.file', 'project.moved', 'project.quoted', 'project.comment',
  'project.file', 'project.order', 'project.production', 'project.delivery', 'project.invoice');--> statement-breakpoint
DELETE FROM "assistant_thread" WHERE "configuration_id" IS NOT NULL;--> statement-breakpoint
DELETE FROM "configuration";--> statement-breakpoint
INSERT INTO "quotation_file" ("id","tenant_id","quotation_id","event_id","name","mime","size","data","uploaded_by","visibility","created_at")
SELECT "id","tenant_id",NULL,NULL,"name","mime","size","data","uploaded_by","visibility","created_at"
FROM "configuration_file" WHERE "configuration_id" IS NULL;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "quotation_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "quotation_event" ADD CONSTRAINT "quotation_event_quotation_id_quotation_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_event" ADD CONSTRAINT "quotation_event_configuration_id_configuration_id_fk" FOREIGN KEY ("configuration_id") REFERENCES "public"."configuration"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_file" ADD CONSTRAINT "quotation_file_quotation_id_quotation_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_file" ADD CONSTRAINT "quotation_file_event_id_quotation_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."quotation_event"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD CONSTRAINT "deal_quotation_tenant_id_organization_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD CONSTRAINT "deal_quotation_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD CONSTRAINT "deal_quotation_quotation_id_quotation_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quotation_tenant_step_idx" ON "quotation" USING btree ("tenant_id","step");--> statement-breakpoint
CREATE INDEX "quotation_tenant_card_idx" ON "quotation" USING btree ("tenant_id","card_code");--> statement-breakpoint
CREATE UNIQUE INDEX "quotation_b1_doc_uq" ON "quotation" USING btree ("tenant_id",coalesce("b1_company", ''),"b1_doc_entry") WHERE "quotation"."b1_doc_entry" is not null;--> statement-breakpoint
CREATE INDEX "quotation_event_quotation_idx" ON "quotation_event" USING btree ("quotation_id","at");--> statement-breakpoint
CREATE INDEX "quotation_event_configuration_idx" ON "quotation_event" USING btree ("configuration_id");--> statement-breakpoint
CREATE INDEX "quotation_file_quotation_idx" ON "quotation_file" USING btree ("quotation_id");--> statement-breakpoint
CREATE INDEX "deal_quotation_deal_idx" ON "deal_quotation" USING btree ("deal_id");--> statement-breakpoint
ALTER TABLE "configuration" ADD CONSTRAINT "configuration_quotation_id_quotation_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "configuration_quotation_idx" ON "configuration" USING btree ("quotation_id");