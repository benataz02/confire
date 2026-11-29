-- Configurations follow a lifecycle fixed in code (docs/superpowers/specs/2026-11-29-hardcoded-lifecycle-design.md):
-- a client's request when it has a portal company, else an internal one (@confire/db/lifecycle LIFECYCLES).
-- Tested by apps/server/test/migrate-lifecycle.test.ts.

-- 1. A configuration on a step its lifecycle lacks (a custom step a workspace added, an internal row on a
--    request step) fails the deploy here, naming it, rather than becoming a row no rule can judge.
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg("id"::text, ', ') INTO bad FROM "configuration"
  WHERE ("portal_card_code" IS NULL AND "step" NOT IN ('draft','quoted','ordered','in_production','delivered','invoiced','reclamation','lost'))
    OR ("portal_card_code" IS NOT NULL AND "step" NOT IN ('draft','submitted','in_review','quoted','accepted','ordered','in_production','delivered','invoiced','reclamation','declined'));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'configurations off their lifecycle: %', bad; END IF;
END $$;--> statement-breakpoint

-- 2. Stored views stop naming what went with the pipelines: the seeded Stalled views go, and any other
--    view's `stalled` or `pipeline` condition is dropped (the lists refuse a filter on a missing field).
DELETE FROM "ui_view" WHERE "table_id" IN ('configs', 'requests') AND "visibility" = 'shared' AND "name" = 'Stalled'
  AND "state"->'filterValues' = '{"stalled":["yes"]}'::jsonb;--> statement-breakpoint
UPDATE "ui_view" SET "state" = "state" #- '{filterValues,stalled}' #- '{filterValues,pipeline}'
WHERE "table_id" IN ('configs', 'requests', 'portal:projects')
  AND ("state"->'filterValues' ? 'stalled' OR "state"->'filterValues' ? 'pipeline');--> statement-breakpoint

-- 3. The column, then the table it pointed at.
ALTER TABLE "configuration" DROP CONSTRAINT "configuration_pipeline_id_pipeline_id_fk";--> statement-breakpoint
DROP INDEX "configuration_tenant_pipeline_step_idx";--> statement-breakpoint
CREATE INDEX "configuration_tenant_step_idx" ON "configuration" USING btree ("tenant_id","step");--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "pipeline_id";--> statement-breakpoint
DROP TABLE "pipeline";
