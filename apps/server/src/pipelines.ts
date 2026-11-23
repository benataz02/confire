import { db, pipeline, SEEDED_PIPELINES } from "@confire/db";

// A workspace's pipelines (spec 2026-11-23 §5.2): the ONLY writer of `pipeline`. Admins save them through
// Settings → Pipelines; every workspace starts with Requests (the portal's default) and Quotes (staff's).

/** A new workspace's pipelines (auth.ts' hook; migration 0030 seeded the older ones). */
export async function seedPipelines(tenantId: string): Promise<void> {
  await db.insert(pipeline).values(Object.values(SEEDED_PIPELINES).map((p) => ({
    tenantId, kind: "config" as const, name: p.name, steps: p.steps, defaultFor: p.defaultFor,
  })));
}
