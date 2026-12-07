-- A draft quotation's DocumentStatus is now `draft` (quotations/router.ts), no longer `bost_Open`: the seeded
-- Quotations views that filter on Open keep listing drafts. Only the shared views still as seeded.
UPDATE "ui_view" SET "state" = jsonb_set("state", '{filterValues,DocumentStatus}', '["draft","bost_Open"]'::jsonb)
WHERE "table_id" = 'b1:Quotations' AND "visibility" = 'shared' AND "name" IN ('Open', 'Assigned to me')
  AND "state"->'filterValues'->'DocumentStatus' = '["bost_Open"]'::jsonb;
