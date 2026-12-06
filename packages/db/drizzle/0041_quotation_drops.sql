ALTER TABLE "configuration_event" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "configuration_file" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "deal_configuration" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "configuration_event" CASCADE;--> statement-breakpoint
DROP TABLE "configuration_file" CASCADE;--> statement-breakpoint
DROP TABLE "deal_configuration" CASCADE;--> statement-breakpoint
DROP INDEX "configuration_tenant_step_idx";--> statement-breakpoint
DROP INDEX "configuration_portal_company_idx";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "customer";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "step";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "step_at";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "client_private";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "portal_card_code";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "assignee_id";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "b1_doc_entry";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "b1_company";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "quoted_at";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "sap_step_at";