-- No quotation table (spec 2026-12-11-no-quotation-table-design.md §4.1). Written by hand in this order: drizzle-kit
-- dropped "quotation" with CASCADE first (taking the foreign keys it then dropped again) and keyed deal_quotation
-- before its columns existed, and it carries no data over.
-- 1. A request's `private` is `draft`; the request gains its lifecycle and its SAP pointer.
UPDATE "request" SET "status" = 'draft' WHERE "status" = 'private';--> statement-breakpoint
ALTER TABLE "request" ALTER COLUMN "status" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "status_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "b1_doc_entry" integer;--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "b1_company" text;--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "quoted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "request" ADD COLUMN "sap_status_at" date;--> statement-breakpoint
CREATE UNIQUE INDEX "request_b1_doc_uq" ON "request" USING btree ("tenant_id","b1_company","b1_doc_entry") WHERE "request"."b1_doc_entry" is not null;--> statement-breakpoint
ALTER TABLE "request" ADD CONSTRAINT "request_b1_pointer_ck" CHECK (("request"."b1_doc_entry" is null) = ("request"."b1_company" is null));--> statement-breakpoint
-- 2. A configuration points at the SAP quotation it was posted on, filled from its quotation before quotation_id goes
-- (a quotation of no known company leaves it a draft: its DocEntry would name nothing).
ALTER TABLE "configuration" ADD COLUMN "b1_doc_entry" integer;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "b1_company" text;--> statement-breakpoint
UPDATE "configuration" c SET "b1_doc_entry" = q."b1_doc_entry", "b1_company" = q."b1_company" FROM "quotation" q
  WHERE c."quotation_id" = q."id" AND q."b1_doc_entry" IS NOT NULL AND q."b1_company" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "configuration_b1_doc_idx" ON "configuration" USING btree ("tenant_id","b1_company","b1_doc_entry");--> statement-breakpoint
ALTER TABLE "configuration" DROP CONSTRAINT "configuration_quotation_id_quotation_id_fk";--> statement-breakpoint
DROP INDEX "configuration_quotation_idx";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "quotation_id";--> statement-breakpoint
-- 3. A deal's links were to quotation rows: they go (dev and the demo VM only), the link is by pointer from now on.
DELETE FROM "deal_quotation";--> statement-breakpoint
ALTER TABLE "deal_quotation" DROP CONSTRAINT "deal_quotation_quotation_id_quotation_id_fk";--> statement-breakpoint
ALTER TABLE "deal_quotation" DROP CONSTRAINT "deal_quotation_quotation_id_pk";--> statement-breakpoint
ALTER TABLE "deal_quotation" DROP COLUMN "quotation_id";--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD COLUMN "b1_company" text NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD COLUMN "b1_doc_entry" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_quotation" ADD CONSTRAINT "deal_quotation_tenant_id_b1_company_b1_doc_entry_pk" PRIMARY KEY("tenant_id","b1_company","b1_doc_entry");--> statement-breakpoint
-- 4. A quotation's own events and files go; a request's stay. A file with neither (the branding logo) stays.
DELETE FROM "quotation_event" WHERE "request_id" IS NULL;--> statement-breakpoint
DELETE FROM "quotation_file" WHERE "request_id" IS NULL AND "quotation_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "quotation_event" DROP CONSTRAINT "quotation_event_quotation_id_quotation_id_fk";--> statement-breakpoint
DROP INDEX "quotation_event_quotation_idx";--> statement-breakpoint
ALTER TABLE "quotation_event" DROP COLUMN "quotation_id";--> statement-breakpoint
ALTER TABLE "quotation_event" ALTER COLUMN "request_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "quotation_file" DROP CONSTRAINT "quotation_file_quotation_id_quotation_id_fk";--> statement-breakpoint
DROP INDEX "quotation_file_quotation_idx";--> statement-breakpoint
ALTER TABLE "quotation_file" DROP COLUMN "quotation_id";--> statement-breakpoint
-- 5. Nothing refers to it now: no CASCADE, so a missed reference fails here rather than vanishing.
DROP TABLE "quotation";
