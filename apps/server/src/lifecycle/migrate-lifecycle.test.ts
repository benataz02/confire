import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

// Migration 0033 (hardcoded-lifecycle spec §5.5) over a database at 0032: the pipeline table and
// configuration.pipeline_id go, every configuration keeps its step, and stored views stop naming the
// fields that went with them. Through drizzle's own migrator, on scratch databases dropped after.

const DRIZZLE = join(import.meta.dir, "../../../../packages/db/drizzle");
const journal = JSON.parse(readFileSync(join(DRIZZLE, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const base = new URL(process.env.DATABASE_URL!);
const admin = new SQL(base.toString());
const made: { name: string; sql: SQL; dir: string }[] = [];

/** A migrations folder holding the journal up to (and with) `upTo`. */
function folder(dir: string, upTo: number) {
  rmSync(join(dir, "meta"), { recursive: true, force: true });
  cpSync(DRIZZLE, dir, { recursive: true });
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= upTo) }));
  return dir;
}

const T = "org_mig33";
const U = "usr_mig33";
const MODEL = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A scratch database at 0032 with one workspace (seeded its pipelines by 0030) and `rows` on them. */
async function at32(rows: [id: string, portal: boolean, step: string][]) {
  const name = `confire_migrate_${Math.random().toString(36).slice(2, 8)}`;
  await admin.unsafe(`create database "${name}"`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  const sql = new SQL(url.toString());
  const dir = mkdtempSync(join(tmpdir(), "cf-mig33-"));
  made.push({ name, sql, dir });
  await migrate(drizzle(sql), { migrationsFolder: folder(dir, 29) });
  await sql`insert into "user" (id, name, email) values (${U}, 'One', 'one@mig33.test')`;
  await sql`insert into organization (id, name, slug, created_at) values (${T}, 'Mig', 'mig33', now())`;
  await sql`insert into config_model (id, tenant_id, name, definition) values (${MODEL}, ${T}, 'M', '{}'::jsonb)`;
  await migrate(drizzle(sql), { migrationsFolder: folder(dir, 32) });
  for (const [cid, portal, step] of rows) {
    await sql`insert into configuration (id, tenant_id, model_id, name, pipeline_id, step, portal_card_code, created_by)
      values (${cid}, ${T}, ${MODEL}, ${cid},
        (select id from pipeline where tenant_id = ${T} and default_for = ${portal ? "portal" : "internal"}),
        ${step}, ${portal ? "C1" : null}, ${U})`;
  }
  return { sql, dir };
}

afterAll(async () => {
  for (const m of made) {
    await m.sql.close();
    await admin.unsafe(`drop database if exists "${m.name}" with (force)`);
    rmSync(m.dir, { recursive: true, force: true });
  }
  await admin.close();
});

const view = (filterValues: Record<string, string[]>) =>
  ({ columns: [], knownColumns: [], sortBy: [], groupBy: [], adaptFilterKeys: [], searchTerm: "", filterValues });

describe("migration 0033: the lifecycle is fixed in code", () => {
  test("drops pipeline_id and pipeline, keeps every configuration's step; strips stalled and pipeline from views", async () => {
    const { sql, dir } = await at32([[id(1), true, "in_review"], [id(2), false, "draft"], [id(3), false, "invoiced"]]);
    const [p] = await sql`select id from pipeline where tenant_id = ${T} and default_for = 'portal'`;
    for (const table of ["configs", "requests"])
      await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U}, ${table}, 'Stalled', 'shared', ${view({ stalled: ["yes"] })})`;
    await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U}, 'configs', 'Mine stalled', 'personal', ${view({ stalled: ["yes"], mine: ["yes"] })})`;
    await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U}, 'requests', 'By pipeline', 'personal', ${view({ pipeline: [p.id], step: ["draft"] })})`;

    await migrate(drizzle(sql), { migrationsFolder: folder(dir, 33) });

    expect(await sql`select step from configuration order by id`).toEqual([{ step: "in_review" }, { step: "draft" }, { step: "invoiced" }]);
    const [t] = await sql`select to_regclass('pipeline') as r`;
    expect(t.r).toBeNull();
    const cols = await sql`select column_name from information_schema.columns where table_name = 'configuration' and column_name = 'pipeline_id'`;
    expect(cols.length).toBe(0);
    expect(await sql`select name from ui_view where name = 'Stalled'`).toEqual([]);
    const [mine] = await sql`select state from ui_view where name = 'Mine stalled'`;
    expect(mine.state.filterValues).toEqual({ mine: ["yes"] });
    const [byPipeline] = await sql`select state from ui_view where name = 'By pipeline'`;
    expect(byPipeline.state.filterValues).toEqual({ step: ["draft"] });
  }, 120_000);

  test("refuses a configuration its lifecycle lacks, naming it", async () => {
    const { sql, dir } = await at32([[id(4), false, "in_review"], [id(5), true, "s_custom"], [id(6), true, "draft"]]);
    let err: unknown;
    try { await migrate(drizzle(sql), { migrationsFolder: folder(dir, 33) }); } catch (e) { err = e; }
    const msg = String((err as { cause?: unknown })?.cause ?? err);
    expect(msg).toContain("configurations off their lifecycle");
    expect(msg).toContain(id(4));
    expect(msg).toContain(id(5));
    expect(msg).not.toContain(id(6));
  }, 120_000);
});
