-- Pipelines on configurations (docs/superpowers/specs/2026-11-23-sales-lifecycle-crm-design.md §5.5).
-- Hand-written (drizzle-kit generate --custom): a rename asked interactively cannot be answered on
-- deploy. Nothing moves between rows: every configuration keeps its id, its events, its files, its links.
-- Tested by apps/server/test/migrate-pipelines.test.ts over every old status and event kind.

-- 1. Renames: a config project is a configuration.
ALTER TABLE "config_project" RENAME TO "configuration";--> statement-breakpoint
ALTER TABLE "configuration" RENAME CONSTRAINT "config_project_pkey" TO "configuration_pkey";--> statement-breakpoint
ALTER INDEX "config_project_portal_company_idx" RENAME TO "configuration_portal_company_idx";--> statement-breakpoint
ALTER TABLE "config_project_event" RENAME TO "configuration_event";--> statement-breakpoint
ALTER TABLE "configuration_event" RENAME CONSTRAINT "config_project_event_pkey" TO "configuration_event_pkey";--> statement-breakpoint
ALTER TABLE "configuration_event" RENAME COLUMN "project_id" TO "configuration_id";--> statement-breakpoint
ALTER TABLE "configuration_event" RENAME CONSTRAINT "config_project_event_project_id_config_project_id_fk" TO "configuration_event_configuration_id_configuration_id_fk";--> statement-breakpoint
ALTER INDEX "config_project_event_project_idx" RENAME TO "configuration_event_configuration_idx";--> statement-breakpoint
ALTER TABLE "project_file" RENAME TO "configuration_file";--> statement-breakpoint
ALTER TABLE "configuration_file" RENAME CONSTRAINT "project_file_pkey" TO "configuration_file_pkey";--> statement-breakpoint
ALTER TABLE "configuration_file" RENAME COLUMN "project_id" TO "configuration_id";--> statement-breakpoint
ALTER TABLE "configuration_file" RENAME CONSTRAINT "project_file_project_id_config_project_id_fk" TO "configuration_file_configuration_id_configuration_id_fk";--> statement-breakpoint
ALTER TABLE "configuration_file" RENAME CONSTRAINT "project_file_event_id_config_project_event_id_fk" TO "configuration_file_event_id_configuration_event_id_fk";--> statement-breakpoint
ALTER INDEX "project_file_project_idx" RENAME TO "configuration_file_configuration_idx";--> statement-breakpoint
ALTER TABLE "assistant_thread" RENAME COLUMN "project_id" TO "configuration_id";--> statement-breakpoint
ALTER TABLE "assistant_thread" RENAME CONSTRAINT "assistant_thread_project_id_config_project_id_fk" TO "assistant_thread_configuration_id_configuration_id_fk";--> statement-breakpoint
ALTER INDEX "assistant_thread_project_uq" RENAME TO "assistant_thread_configuration_uq";--> statement-breakpoint
ALTER TABLE "ai_usage" RENAME COLUMN "project_id" TO "configuration_id";--> statement-breakpoint
ALTER TABLE "sap_connection" ADD COLUMN "beas" boolean DEFAULT false NOT NULL;--> statement-breakpoint

-- 2. Pipelines and folders; Requests and Quotes for every workspace (SEEDED_PIPELINES, @confire/db/pipeline).
CREATE TABLE "pipeline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"default_for" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "pipeline_tenant_idx" ON "pipeline" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_tenant_default_uq" ON "pipeline" USING btree ("tenant_id","default_for") WHERE "pipeline"."default_for" is not null;--> statement-breakpoint
INSERT INTO "pipeline" ("tenant_id", "kind", "name", "steps", "default_for")
SELECT o."id", 'config', s.name, s.steps, s.default_for FROM "organization" o CROSS JOIN (VALUES
  ('Requests', 'portal', '[{"key":"draft","turn":"client"},{"key":"submitted","turn":"staff","editable":false},{"key":"in_review","turn":"staff"},{"key":"quoted","fixed":"quoted"},{"key":"accepted","turn":"staff"},{"key":"ordered","fixed":"ordered"},{"key":"in_production","fixed":"in_production"},{"key":"delivered","fixed":"delivered"},{"key":"invoiced","fixed":"invoiced"},{"key":"reclamation","fixed":"reclamation"},{"key":"declined","turn":"staff","outcome":"lost"}]'::jsonb),
  ('Quotes', 'internal', '[{"key":"draft","turn":"staff"},{"key":"quoted","fixed":"quoted"},{"key":"ordered","fixed":"ordered"},{"key":"in_production","fixed":"in_production"},{"key":"delivered","fixed":"delivered"},{"key":"invoiced","fixed":"invoiced"},{"key":"reclamation","fixed":"reclamation"},{"key":"lost","turn":"staff","outcome":"lost"}]'::jsonb)
) AS s(name, default_for, steps);--> statement-breakpoint

-- 3. Each configuration's pipeline and step: a client's request on Requests, a staff configuration on
--    Quotes. `returned` is a draft staff sent back (not private); an answered quote is Accepted.
ALTER TABLE "configuration" ADD COLUMN "pipeline_id" uuid;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "step_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "configuration" ADD COLUMN "client_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "configuration" c SET
  "pipeline_id" = (SELECT p."id" FROM "pipeline" p WHERE p."tenant_id" = c."tenant_id"
    AND p."default_for" = CASE WHEN c."portal_card_code" IS NULL THEN 'internal' ELSE 'portal' END),
  "step" = CASE
    WHEN c."status" = 'returned' THEN 'draft'
    WHEN c."status" = 'claim' THEN CASE WHEN c."portal_card_code" IS NULL THEN 'draft' ELSE 'in_review' END
    WHEN c."status" = 'quoted' AND c."quote_response" = 'accepted' AND c."portal_card_code" IS NOT NULL THEN 'accepted'
    -- Quotes has no request steps: an internal row that somehow holds one (a script, a hand edit) is a draft.
    WHEN c."portal_card_code" IS NULL AND c."status" NOT IN ('draft','quoted','ordered','delivered','invoiced') THEN 'draft'
    ELSE c."status" END,
  "client_private" = c."portal_card_code" IS NOT NULL AND c."status" = 'draft',
  "step_at" = coalesce((SELECT max(e."at") FROM "configuration_event" e WHERE e."configuration_id" = c."id"
    AND e."kind" IN ('submitted','resubmitted','withdrawn','accepted','returned','declined','quoted','reopened',
      'quote_accepted','quote_declined','ordered','delivered','invoiced')), c."updated_at");--> statement-breakpoint
-- A configuration left without a pipeline or step fails the deploy here, naming it, rather than as a bare
-- "column contains null values" below.
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(c."id"::text || ' (' || coalesce(c."status", '?') || ')', ', ') INTO bad FROM "configuration" c
  WHERE c."pipeline_id" IS NULL OR c."step" IS NULL
    OR NOT EXISTS (SELECT 1 FROM "pipeline" p, jsonb_array_elements(p."steps") s WHERE p."id" = c."pipeline_id" AND s->>'key' = c."step");
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'configurations without a pipeline step: %', bad; END IF;
END $$;--> statement-breakpoint
ALTER TABLE "configuration" ALTER COLUMN "pipeline_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "configuration" ALTER COLUMN "step" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "configuration" ADD CONSTRAINT "configuration_pipeline_id_pipeline_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipeline"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "configuration_tenant_pipeline_step_idx" ON "configuration" USING btree ("tenant_id","pipeline_id","step");--> statement-breakpoint

-- 4. Every status event is `moved`: where to (the step table above), from where (the previous one's
--    `to`, else the first step) and who moved it. Payloads are kept.
WITH m AS (
  SELECT e."id", c."portal_card_code" IS NOT NULL AS portal,
    CASE e."kind"
      WHEN 'submitted' THEN 'submitted' WHEN 'resubmitted' THEN 'submitted'
      WHEN 'withdrawn' THEN 'draft' WHEN 'returned' THEN 'draft'
      WHEN 'accepted' THEN 'in_review' WHEN 'quote_declined' THEN 'in_review'
      WHEN 'reopened' THEN CASE WHEN c."portal_card_code" IS NULL THEN 'draft' ELSE 'in_review' END
      WHEN 'quote_accepted' THEN 'accepted'
      ELSE e."kind" END AS "to",
    CASE WHEN e."kind" IN ('submitted','resubmitted','withdrawn','quote_accepted','quote_declined') THEN 'client'
      WHEN e."kind" IN ('ordered','delivered','invoiced') THEN 'sap' ELSE 'staff' END AS "by",
    e."configuration_id", e."at"
  FROM "configuration_event" e JOIN "configuration" c ON c."id" = e."configuration_id"
  WHERE e."kind" IN ('submitted','resubmitted','withdrawn','accepted','returned','declined','quoted','reopened',
    'quote_accepted','quote_declined','ordered','delivered','invoiced')
), f AS (
  SELECT m.*, coalesce(lag(m."to") OVER (PARTITION BY m."configuration_id" ORDER BY m."at", m."id"), 'draft') AS "from" FROM m
)
UPDATE "configuration_event" e SET "kind" = 'moved',
  "payload" = coalesce(e."payload", '{}'::jsonb) || jsonb_build_object('to', f."to", 'from', f."from", 'by', f."by")
FROM f WHERE f."id" = e."id";--> statement-breakpoint

-- 5. Notification switches: a replacement is off where the user had switched off every type it replaces.
INSERT INTO "notification_optout" ("user_id", "tenant_id", "type", "channel")
SELECT "user_id", "tenant_id", 'request.moved', "channel" FROM "notification_optout"
WHERE "type" IN ('request.submitted','request.resubmitted','request.quote_accepted','request.quote_declined')
GROUP BY "user_id", "tenant_id", "channel" HAVING count(DISTINCT "type") = 4
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "notification_optout" ("user_id", "tenant_id", "type", "channel")
SELECT "user_id", "tenant_id", 'project.moved', "channel" FROM "notification_optout"
WHERE "type" IN ('project.accepted','project.returned','project.declined')
GROUP BY "user_id", "tenant_id", "channel" HAVING count(DISTINCT "type") = 3
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "notification_optout" WHERE "type" IN ('request.submitted','request.resubmitted','request.quote_accepted',
  'request.quote_declined','project.accepted','project.returned','project.declined');--> statement-breakpoint
-- A bell row carries its own params: the replacement's title names the step it moved to (`params.step`).
UPDATE "notification" SET "type" = 'request.moved', "params" = "params" || jsonb_build_object('step', CASE "type"
    WHEN 'request.quote_accepted' THEN 'accepted' WHEN 'request.quote_declined' THEN 'in_review' ELSE 'submitted' END)
WHERE "type" IN ('request.submitted','request.resubmitted','request.quote_accepted','request.quote_declined');--> statement-breakpoint
UPDATE "notification" SET "type" = 'project.moved', "params" = "params" || jsonb_build_object('step', CASE "type"
    WHEN 'project.accepted' THEN 'in_review' WHEN 'project.returned' THEN 'draft' ELSE 'declined' END)
WHERE "type" IN ('project.accepted','project.returned','project.declined');--> statement-breakpoint

-- 6. Stored references to `status` read `step`. The seeded shared views (migration 0016, unchanged since)
--    become today's seeded ones (ui-views.ts SEEDED_VIEWS: Open = the step's outcome is open); every other
--    view keeps its filter, its values mapped like the steps. Reports over Configurations likewise: a
--    lowercase "status" is only ever a Confire field there (SAP's are PascalCase).
-- The seeded Open views keep any other filter an admin added; only their status condition is replaced.
UPDATE "ui_view" SET "state" = jsonb_set("state", '{filterValues}',
  (("state"->'filterValues') - 'status') || '{"outcome":["open"]}'::jsonb)
WHERE "visibility" = 'shared' AND (
  ("table_id" = 'configs' AND "name" IN ('Open', 'Created by me') AND "state"->'filterValues'->'status' = '["draft"]'::jsonb)
  OR ("table_id" = 'requests' AND "name" IN ('Open', 'Assigned to me')
    AND "state"->'filterValues'->'status' = '["submitted","in_review","returned"]'::jsonb));--> statement-breakpoint
-- Every other view, shared or personal, staff's lists and the portal's: the field is `step` wherever the
-- state names it (filters, sort, grouping, columns, Adapt Filters), its values mapped like the steps —
-- `quoted` widened by `accepted`, as a quoted request whose quote was accepted is Accepted now.
UPDATE "ui_view" SET "state" = jsonb_set(replace("state"::text, '"status"', '"step"')::jsonb, '{filterValues,step}', (
    SELECT coalesce(jsonb_agg(z.v ORDER BY z.o), '[]'::jsonb) FROM (
      SELECT y.v, min(y.o) AS o FROM (
        SELECT CASE x.v WHEN 'returned' THEN 'draft' WHEN 'claim' THEN 'in_review' ELSE x.v END AS v, x.o::numeric AS o
        FROM jsonb_array_elements_text("state"->'filterValues'->'status') WITH ORDINALITY AS x(v, o)
        UNION ALL SELECT 'accepted', x.o + 0.5 FROM jsonb_array_elements_text("state"->'filterValues'->'status') WITH ORDINALITY AS x(v, o)
          WHERE x.v = 'quoted') y
      GROUP BY y.v) z))
WHERE "table_id" IN ('configs', 'requests', 'portal:projects') AND jsonb_typeof("state"->'filterValues'->'status') = 'array';--> statement-breakpoint
UPDATE "ui_view" SET "state" = replace("state"::text, '"status"', '"step"')::jsonb
WHERE "table_id" IN ('configs', 'requests', 'portal:projects') AND "state"::text LIKE '%"status"%';--> statement-breakpoint
INSERT INTO "ui_view" ("tenant_id", "user_id", "table_id", "name", "visibility", "is_default", "state")
SELECT DISTINCT ON (v."tenant_id", v."table_id") v."tenant_id", v."user_id", v."table_id", 'Stalled', 'shared', false,
  '{"columns":[],"knownColumns":[],"sortBy":[],"groupBy":[],"adaptFilterKeys":[],"filterValues":{"stalled":["yes"]},"searchTerm":""}'::jsonb
FROM "ui_view" v
WHERE v."table_id" IN ('configs', 'requests') AND v."visibility" = 'shared'
  AND NOT EXISTS (SELECT 1 FROM "ui_view" s WHERE s."tenant_id" = v."tenant_id" AND s."table_id" = v."table_id"
    AND s."visibility" = 'shared' AND lower(s."name") = 'stalled')
ORDER BY v."tenant_id", v."table_id", v."created_at";--> statement-breakpoint
-- ponytail: a text replace over the whole definition — a title or a derive named exactly "status" or
--           "returned" would be renamed too; scoped to the field keys if a report is ever seen to need it.
--           A filter value "quoted" is not widened here (a report's conditions are not lists of steps).
UPDATE "assistant_report" SET "definition" = replace(replace(replace("definition"::text,
  '"status"', '"step"'), '"returned"', '"draft"'), '"claim"', '"in_review"')::jsonb
WHERE "definition"::text LIKE '%"Configurations"%';--> statement-breakpoint
-- The Configurations list's customer filter is `cardCode` through the BP value help now: a view that
-- put `customerName` in its bar gets `cardCode` in its place (a key listed twice keeps its first
-- place). Its typed text was a contains over the name, so it is dropped, never turned into keys.
UPDATE "ui_view" SET "state" = jsonb_set("state", '{adaptFilterKeys}', (
    SELECT coalesce(jsonb_agg(z.k ORDER BY z.o), '[]'::jsonb) FROM (
      SELECT CASE x.k WHEN 'customerName' THEN 'cardCode' ELSE x.k END AS k, min(x.o) AS o
      FROM jsonb_array_elements_text("state"->'adaptFilterKeys') WITH ORDINALITY AS x(k, o)
      GROUP BY 1) z)) #- '{filterValues,customerName}'
WHERE "table_id" = 'configs' AND jsonb_typeof("state"->'adaptFilterKeys') = 'array'
  AND ("state"->'adaptFilterKeys' ? 'customerName' OR "state"->'filterValues' ? 'customerName');--> statement-breakpoint

-- 7. The status is gone: the step replaced it, a quote's answer is a move.
DROP INDEX "config_project_tenant_status_idx";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "quote_response";--> statement-breakpoint
ALTER TABLE "configuration" DROP COLUMN "quote_responded_at";
