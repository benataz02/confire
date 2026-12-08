-- Requests (spec 2026-12-08-requests-design.md): a portal customer's unposted quotation is its own record. The
-- unposted quotations go (their configurations, events and files cascade), and so do bell rows to their pages.
DELETE FROM "quotation" WHERE "b1_doc_entry" IS NULL;--> statement-breakpoint
DELETE FROM "notification" WHERE "path" LIKE '/quotations/%' OR "path" LIKE '%?quotation=%';--> statement-breakpoint
CREATE TABLE "request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"card_code" text NOT NULL,
	"card_name" text,
	"sales_person_code" integer,
	"header" jsonb NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'private' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quotation_event" ALTER COLUMN "quotation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "quotation_event" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "quotation_file" ADD COLUMN "request_id" uuid;--> statement-breakpoint
CREATE INDEX "request_tenant_status_idx" ON "request" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "request_tenant_card_idx" ON "request" USING btree ("tenant_id","card_code");--> statement-breakpoint
ALTER TABLE "configuration" ADD CONSTRAINT "configuration_request_id_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_event" ADD CONSTRAINT "quotation_event_request_id_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_file" ADD CONSTRAINT "quotation_file_request_id_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "configuration_request_idx" ON "configuration" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "quotation_event_request_idx" ON "quotation_event" USING btree ("request_id","at");--> statement-breakpoint
CREATE INDEX "quotation_file_request_idx" ON "quotation_file" USING btree ("request_id");--> statement-breakpoint
ALTER TABLE "quotation" DROP COLUMN "draft";--> statement-breakpoint
ALTER TABLE "quotation" DROP COLUMN "client_private";--> statement-breakpoint
-- Staff keep no drafts any more: 0043's `draft` DocumentStatus filter would reach SAP (BoStatus has no `draft`).
UPDATE "ui_view" SET "state" = jsonb_set("state", '{filterValues,DocumentStatus}', '["bost_Open"]'::jsonb)
WHERE "table_id" = 'b1:Quotations' AND "state"->'filterValues'->'DocumentStatus' ? 'draft';
