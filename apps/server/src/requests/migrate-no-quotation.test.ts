import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

// Migration 0049 (no-quotation-table spec §4.1) over a database at 0048 holding a quotation with a configuration, an
// event, a file and a deal link, the branding logo, and a private and a sent request. It runs through drizzle's own
// migrator, as `drizzle-kit migrate` does on deploy. Its own scratch database, dropped after.

const DRIZZLE = join(import.meta.dir, "../../../../packages/db/drizzle");
const journal = JSON.parse(readFileSync(join(DRIZZLE, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
const name = `confire_migrate_${Math.random().toString(36).slice(2, 8)}`;
const base = new URL(process.env.DATABASE_URL!);
const url = new URL(base);
url.pathname = `/${name}`;
let admin: SQL, sql: SQL, dir: string;

/** A migrations folder holding the journal up to (and with) `upTo`. */
function folder(upTo: number) {
  rmSync(join(dir, "meta"), { recursive: true, force: true });
  cpSync(DRIZZLE, dir, { recursive: true });
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= upTo) }));
  return dir;
}

const T = "org_mig";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [MODEL, Q, CONFIG, ORPHAN, EVENT, FILE, LOGO, PRIVATE, SENT, SENT_EVENT, COMPANY, PIPELINE, DEAL] =
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(id);

beforeAll(async () => {
  admin = new SQL(base.toString());
  await admin.unsafe(`create database "${name}"`);
  sql = new SQL(url.toString());
  dir = mkdtempSync(join(tmpdir(), "cf-mig-"));
  await migrate(drizzle(sql), { migrationsFolder: folder(48) });

  await sql`insert into organization (id, name, slug, created_at) values (${T}, 'Mig', 'mig', now())`;
  await sql`insert into config_model (id, tenant_id, name, definition) values (${MODEL}, ${T}, 'M', '{}'::jsonb)`;
  await sql`insert into quotation (id, tenant_id, step, b1_doc_entry, b1_company) values (${Q}, ${T}, 'accepted', 7, 'SBO')`;
  // A quotation of no known company: its configuration's DocEntry would name nothing, so it is a draft again.
  await sql`insert into quotation (id, tenant_id, step, b1_doc_entry) values (${id(14)}, ${T}, 'quoted', 8)`;
  await sql`insert into configuration (id, tenant_id, model_id, name, created_by, quotation_id) values (${CONFIG}, ${T}, ${MODEL}, 'posted', 'u', ${Q})`;
  await sql`insert into configuration (id, tenant_id, model_id, name, created_by, quotation_id) values (${ORPHAN}, ${T}, ${MODEL}, 'nowhere', 'u', ${id(14)})`;
  await sql`insert into quotation_event (id, tenant_id, quotation_id, kind, actor_side) values (${EVENT}, ${T}, ${Q}, 'comment', 'internal')`;
  await sql`insert into quotation_file (id, tenant_id, quotation_id, event_id, name, mime, size, data)
    values (${FILE}, ${T}, ${Q}, ${EVENT}, 'a.pdf', 'application/pdf', 1, ${Buffer.from("x")})`;
  await sql`insert into quotation_file (id, tenant_id, name, mime, size, data) values (${LOGO}, ${T}, 'logo.png', 'image/png', 1, ${Buffer.from("x")})`;
  await sql`insert into request (id, tenant_id, card_code, header, status) values (${PRIVATE}, ${T}, 'C1', '{"CardCode":"C1"}'::jsonb, 'private')`;
  await sql`insert into request (id, tenant_id, card_code, header, status) values (${SENT}, ${T}, 'C1', '{"CardCode":"C1"}'::jsonb, 'submitted')`;
  await sql`insert into quotation_event (id, tenant_id, request_id, kind, actor_side) values (${SENT_EVENT}, ${T}, ${SENT}, 'submitted', 'external')`;
  await sql`insert into company (id, tenant_id, name) values (${COMPANY}, ${T}, 'Co')`;
  await sql`insert into pipeline (id, tenant_id, name, steps) values (${PIPELINE}, ${T}, 'P', '[]'::jsonb)`;
  await sql`insert into deal (id, tenant_id, company_id, pipeline_id, name, step, created_by) values (${DEAL}, ${T}, ${COMPANY}, ${PIPELINE}, 'D', 's1', 'u')`;
  await sql`insert into deal_quotation (tenant_id, deal_id, quotation_id) values (${T}, ${DEAL}, ${Q})`;

  await migrate(drizzle(sql), { migrationsFolder: folder(49) });
}, 120_000);

afterAll(async () => {
  await sql?.close();
  await admin?.unsafe(`drop database if exists "${name}" with (force)`);
  await admin?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("migration 0049: no quotation table", () => {
  test("a configuration keeps its row, pointing at its SAP quotation; one of no known company is a draft again", async () => {
    const rows = await sql`select id, b1_doc_entry, b1_company from configuration where tenant_id = ${T} order by name`;
    expect(rows.map((r: Record<string, unknown>) => [r.id, r.b1_doc_entry, r.b1_company])).toEqual([[ORPHAN, null, null], [CONFIG, 7, "SBO"]]);
  });

  test("a private request is a draft; a sent one and its events stay", async () => {
    const rows = await sql`select id, status from request where tenant_id = ${T} order by id`;
    expect(rows.map((r: Record<string, unknown>) => [r.id, r.status])).toEqual([[PRIVATE, "draft"], [SENT, "submitted"]]);
    const events = await sql`select id from quotation_event where tenant_id = ${T}`;
    expect(events.map((e: { id: string }) => e.id)).toEqual([SENT_EVENT]);
  });

  test("a quotation's file and deal link go; the logo stays; the quotation table is gone", async () => {
    const files = await sql`select id from quotation_file where tenant_id = ${T}`;
    expect(files.map((f: { id: string }) => f.id)).toEqual([LOGO]);
    expect(await sql`select * from deal_quotation`).toEqual([]);
    const [t] = await sql`select to_regclass('quotation') as q`;
    expect(t.q).toBeNull();
    const cols = await sql`select table_name, column_name from information_schema.columns where column_name = 'quotation_id'`;
    expect(cols).toEqual([]);
  });
});
