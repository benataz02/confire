ALTER TABLE "configuration" ALTER COLUMN "quotation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sap_connection" DROP COLUMN "new_item_code";--> statement-breakpoint
-- Configured lines (spec 2026-12-07-configure-lines-design.md §5.12). Staff drafts go: staff quote in SAP's
-- create form now. Their configurations, events and files cascade.
DELETE FROM "quotation" WHERE "draft" IS NOT NULL AND NOT "from_portal";--> statement-breakpoint
-- A portal draft's configurations were all blocks, which are gone.
DELETE FROM "configuration" c USING "quotation" q WHERE q."id" = c."quotation_id" AND q."draft" IS NOT NULL;--> statement-breakpoint
-- A portal draft keeps its item lines as DocumentLines: no kind, never a price.
UPDATE "quotation" SET "draft" = jsonb_set("draft", '{lines}', coalesce((
  SELECT jsonb_agg(l - 'kind' - 'UnitPrice' ORDER BY n) FROM jsonb_array_elements("draft"->'lines') WITH ORDINALITY x(l, n)
  WHERE l->>'kind' = 'item'), '[]'::jsonb))
WHERE "draft" IS NOT NULL;--> statement-breakpoint
UPDATE "configuration" SET "tables" = "tables" - 'items', "selection" = NULL;--> statement-breakpoint
-- A model loses its items table: from `tables`, from its group (a group left empty goes), and from history,
-- where a mapping on its item code moves to the lines' part code.
CREATE FUNCTION pg_temp.cf_strip_items(d jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE k jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(t->>'key'), '[]'::jsonb) INTO k
  FROM jsonb_array_elements(coalesce(d->'tables', '[]'::jsonb)) t WHERE t->>'role' = 'items';
  IF k = '[]'::jsonb THEN RETURN d; END IF;
  d := jsonb_set(d, '{tables}', (SELECT coalesce(jsonb_agg(t ORDER BY n), '[]'::jsonb)
    FROM jsonb_array_elements(d->'tables') WITH ORDINALITY x(t, n) WHERE t->>'role' IS DISTINCT FROM 'items'));
  d := jsonb_set(d, '{structure,sections}', (SELECT coalesce(jsonb_agg(jsonb_set(s, '{groups}', (
      SELECT coalesce(jsonb_agg(jsonb_set(g, '{params}', (
          SELECT coalesce(jsonb_agg(p ORDER BY pn), '[]'::jsonb) FROM jsonb_array_elements(g->'params') WITH ORDINALITY y(p, pn)
          WHERE NOT k ? (p #>> '{}'))) ORDER BY gn), '[]'::jsonb)
      FROM jsonb_array_elements(s->'groups') WITH ORDINALITY z(g, gn)
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(g->'params') q WHERE k ? q)
         OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(g->'params') q WHERE NOT k ? q))) ORDER BY sn), '[]'::jsonb)
    FROM jsonb_array_elements(d->'structure'->'sections') WITH ORDINALITY w(s, sn)));
  IF jsonb_typeof(d->'history'->'mappings') = 'array' THEN
    d := jsonb_set(d, '{history,mappings}', (SELECT coalesce(jsonb_agg(
        CASE WHEN k ? coalesce(m->>'table', '') THEN m || '{"table":"lines","param":"U_CF_ItemCode"}'::jsonb ELSE m END ORDER BY mn), '[]'::jsonb)
      FROM jsonb_array_elements(d->'history'->'mappings') WITH ORDINALITY v(m, mn)
      WHERE NOT k ? coalesce(m->>'table', '') OR m->>'param' = 'itemcode'));
  END IF;
  RETURN d;
END $$;--> statement-breakpoint
UPDATE "config_model" SET "definition" = pg_temp.cf_strip_items("definition");--> statement-breakpoint
UPDATE "config_model_version" SET "definition" = pg_temp.cf_strip_items("definition");
