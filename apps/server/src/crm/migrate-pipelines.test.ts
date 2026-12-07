import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

// Migration 0030 (pipelines spec §5.5) over a database at 0029 holding every old status, event kind, a file,
// a quotation two configurations share, opt-outs, a saved view and a report on `status`. It runs through
// drizzle's own migrator, as `drizzle-kit migrate` does on deploy. Its own scratch database, dropped after.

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
const U1 = "usr_mig1", U2 = "usr_mig2";
const MODEL = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FILE = "00000000-0000-4000-8000-00000000f11e";

/** id → [old status, portal?, quote_response, the status events in order] */
const ROWS: Record<string, [string, boolean, string | null, string[]]> = {
  [id(10)]: ["draft", true, null, []],
  [id(11)]: ["submitted", true, null, ["submitted"]],
  [id(12)]: ["in_review", true, null, ["submitted", "accepted"]],
  [id(13)]: ["returned", true, null, ["submitted", "accepted", "returned"]],
  [id(14)]: ["declined", true, null, ["submitted", "declined"]],
  [id(15)]: ["quoted", true, null, ["submitted", "accepted", "quoted"]],
  [id(16)]: ["quoted", true, "accepted", ["submitted", "accepted", "quoted", "quote_accepted"]],
  [id(17)]: ["ordered", true, "accepted", ["submitted", "accepted", "quoted", "quote_accepted", "ordered"]],
  [id(18)]: ["in_review", true, "declined", ["submitted", "accepted", "quoted", "quote_declined"]],
  [id(19)]: ["claim", true, null, ["submitted"]],
  [id(24)]: ["submitted", true, null, ["submitted", "withdrawn", "resubmitted"]],
  [id(25)]: ["submitted", false, null, []], // an internal row on a request status (a hand edit): a draft
  [id(20)]: ["draft", false, null, ["quoted", "reopened"]],
  [id(21)]: ["quoted", false, null, ["quoted"]],
  [id(22)]: ["delivered", false, null, ["quoted", "ordered", "delivered"]],
  [id(23)]: ["invoiced", false, null, ["quoted", "invoiced"]],
};

beforeAll(async () => {
  admin = new SQL(base.toString());
  await admin.unsafe(`create database "${name}"`);
  sql = new SQL(url.toString());
  dir = mkdtempSync(join(tmpdir(), "cf-mig-"));
  await migrate(drizzle(sql), { migrationsFolder: folder(29) });

  await sql`insert into "user" (id, name, email) values (${U1}, 'One', 'one@mig.test'), (${U2}, 'Two', 'two@mig.test')`;
  await sql`insert into organization (id, name, slug, created_at) values (${T}, 'Mig', 'mig', now())`;
  await sql`insert into member (id, organization_id, user_id, role, created_at) values ('mem_mig', ${T}, ${U1}, 'owner', now())`;
  await sql`insert into config_model (id, tenant_id, name, definition) values (${MODEL}, ${T}, 'M', '{}'::jsonb)`;
  let minute = 0;
  for (const [pid, [status, portal, resp, events]] of Object.entries(ROWS)) {
    // 21 and 22 share quotation 900, as Copy to → Quotation leaves them
    const doc = pid === id(21) || pid === id(22) ? 900 : events.includes("quoted") ? Number(pid.slice(-2)) : null;
    await sql`insert into config_project (id, tenant_id, model_id, name, status, portal_card_code, quote_response, created_by,
      b1_doc_entry, b1_company, updated_at)
      values (${pid}, ${T}, ${MODEL}, ${pid}, ${status}, ${portal ? "C1" : null}, ${resp}, ${U1}, ${doc}, ${doc ? "SBO" : null},
        '2026-01-01T00:00:00Z')`;
    await sql`insert into config_project_event (tenant_id, project_id, kind, actor_side, at)
      values (${T}, ${pid}, 'created', ${portal ? "external" : "internal"}, ${new Date(Date.UTC(2026, 0, 2, 0, minute++))})`;
    for (const kind of events) {
      const side = ["submitted", "resubmitted", "withdrawn", "quote_accepted", "quote_declined"].includes(kind) ? "external" : "internal";
      const payload = kind === "quoted" ? { docEntry: doc, docNum: doc, value: 10, mode: "created", inputs: { entries: {}, batches: [], tables: {} } }
        : ["ordered", "delivered", "invoiced"].includes(kind) ? { entity: "Orders", docEntry: 1, docNum: 1, docDate: "2026-02-01", company: "SBO" } : null;
      await sql`insert into config_project_event (tenant_id, project_id, kind, actor_side, payload, at)
        values (${T}, ${pid}, ${kind}, ${side}, ${payload}, ${new Date(Date.UTC(2026, 0, 2, 0, minute++))})`;
    }
  }
  const [ev] = await sql`select id from config_project_event where project_id = ${id(12)} and kind = 'created'`;
  await sql`insert into config_project_event (id, tenant_id, project_id, kind, actor_side, payload)
    values ('00000000-0000-4000-8000-0000000000ee', ${T}, ${id(12)}, 'file', 'internal', '{"fileId":"x","name":"a.pdf","size":1}')`;
  await sql`insert into project_file (id, tenant_id, project_id, event_id, name, mime, size, data)
    values (${FILE}, ${T}, ${id(12)}, '00000000-0000-4000-8000-0000000000ee', 'a.pdf', 'application/pdf', 1, ${Buffer.from("x")})`;
  void ev;
  // U1 switched off every request type the replacement covers (by mail); U2 only two of them.
  for (const type of ["request.submitted", "request.resubmitted", "request.quote_accepted", "request.quote_declined"])
    await sql`insert into notification_optout (user_id, tenant_id, type, channel) values (${U1}, ${T}, ${type}, 'mail')`;
  for (const type of ["request.submitted", "request.resubmitted"])
    await sql`insert into notification_optout (user_id, tenant_id, type, channel) values (${U2}, ${T}, ${type}, 'mail')`;
  await sql`insert into notification (tenant_id, user_id, type, params, path) values (${T}, ${U1}, 'project.returned', '{"name":"X"}', '/projects/x')`;
  const view = { columns: [], knownColumns: [], sortBy: [], groupBy: [], adaptFilterKeys: [], searchTerm: "",
    filterValues: { status: ["quoted", "returned"], mine: ["yes"] } };
  await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U1}, 'configs', 'Mine quoted', 'personal', ${view})`;
  await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, is_default, state) values (${T}, ${U1}, 'configs', 'Open', 'shared', false,
    ${{ ...view, filterValues: { status: ["draft"], cardCode: ["C1"] } }})`;
  await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U1}, 'portal:projects', 'Mine', 'personal',
    ${{ ...view, sortBy: [{ id: "status", desc: false }], filterValues: { status: ["submitted"] } }})`;
  await sql`insert into ui_view (tenant_id, user_id, table_id, name, visibility, state) values (${T}, ${U1}, 'requests', 'All', 'shared',
    ${{ ...view, filterValues: {} }})`;
  const report = { title: "R", datasets: { d: { from: [{ entity: "Configurations", filter: [{ field: "status", op: "eq", value: "returned" }] }] } },
    widgets: [{ kind: "chart", dimension: "status" }], filters: [{ field: "status" }] };
  await sql`insert into assistant_report (tenant_id, user_id, definition) values (${T}, ${U1}, ${report})`;

  await migrate(drizzle(sql), { migrationsFolder: folder(30) });
}, 120_000);

afterAll(async () => {
  await sql?.close();
  await admin?.unsafe(`drop database if exists "${name}" with (force)`);
  await admin?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("migration 0030: pipelines", () => {
  test("the seeded pipelines hold the lifecycles' steps, one default per origin", async () => {
    const rows = await sql`select name, kind, default_for, steps from pipeline where tenant_id = ${T} order by name`;
    expect(rows.map((r: { name: string }) => r.name)).toEqual(["Quotes", "Requests"]);
    const byName = Object.fromEntries(rows.map((r: { name: string; steps: unknown; default_for: string }) => [r.name, r]));
    // 0033 dropped the table for code lifecycles, and the quotations refactor merged those into one: these are the
    // two lists 0030 seeded, as they stood then.
    const keys = (steps: { key: string }[]) => steps.map((s) => s.key);
    const docs = ["ordered", "in_production", "delivered", "invoiced", "reclamation"];
    expect(keys(byName.Requests.steps)).toEqual(["draft", "submitted", "in_review", "quoted", "accepted", ...docs, "declined"]);
    expect(keys(byName.Quotes.steps)).toEqual(["draft", "quoted", ...docs, "lost"]);
    expect(byName.Requests.default_for).toBe("portal");
    expect(byName.Quotes.default_for).toBe("internal");
  });

  test("every configuration keeps its id, events and file, on the mapped step", async () => {
    const rows = await sql`select c.id, c.step, c.client_private, p.name as pipeline,
        (select count(*)::int from configuration_event e where e.configuration_id = c.id) as events
      from configuration c join pipeline p on p.id = c.pipeline_id where c.tenant_id = ${T}`;
    const got = Object.fromEntries(rows.map((r: { id: string }) => [r.id, r]));
    const expectStep: Record<string, [string, string, boolean]> = {
      [id(10)]: ["Requests", "draft", true], [id(11)]: ["Requests", "submitted", false], [id(12)]: ["Requests", "in_review", false],
      [id(13)]: ["Requests", "draft", false], [id(14)]: ["Requests", "declined", false], [id(15)]: ["Requests", "quoted", false],
      [id(16)]: ["Requests", "accepted", false], [id(17)]: ["Requests", "ordered", false], [id(18)]: ["Requests", "in_review", false],
      [id(20)]: ["Quotes", "draft", false], [id(21)]: ["Quotes", "quoted", false], [id(22)]: ["Quotes", "delivered", false],
      [id(23)]: ["Quotes", "invoiced", false], [id(19)]: ["Requests", "in_review", false], [id(24)]: ["Requests", "submitted", false],
      [id(25)]: ["Quotes", "draft", false],
    };
    for (const [pid, [pipeline, step, priv]] of Object.entries(expectStep)) {
      expect(got[pid]).toMatchObject({ pipeline, step, client_private: priv });
      expect(got[pid].events).toBe(1 + ROWS[pid]![3].length + (pid === id(12) ? 1 : 0));
    }
    const [f] = await sql`select configuration_id from configuration_file where id = ${FILE}`;
    expect(f.configuration_id).toBe(id(12));
  });

  test("step_at is the latest status event's time, else updated_at", async () => {
    const [a] = await sql`select step_at from configuration where id = ${id(11)}`;
    const [e] = await sql`select max(at) as at from configuration_event where configuration_id = ${id(11)} and kind = 'moved'`;
    expect(new Date(a.step_at).getTime()).toBe(new Date(e.at).getTime());
    const [b] = await sql`select step_at from configuration where id = ${id(10)}`;
    expect(new Date(b.step_at).toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  test("withdraw and resubmit are client moves", async () => {
    const rows = await sql`select payload from configuration_event where configuration_id = ${id(24)} and kind = 'moved' order by at`;
    expect(rows.map((r: { payload: Record<string, unknown> }) => [r.payload.from, r.payload.to, r.payload.by])).toEqual([
      ["draft", "submitted", "client"], ["submitted", "draft", "client"], ["draft", "submitted", "client"],
    ]);
  });

  test("status events are `moved`, with to, from and by", async () => {
    const rows = await sql`select kind, payload from configuration_event where configuration_id = ${id(18)} order by at`;
    expect(rows.map((r: { kind: string }) => r.kind)).toEqual(["created", "moved", "moved", "moved", "moved"]);
    expect(rows.slice(1).map((r: { payload: Record<string, unknown> }) => [r.payload.from, r.payload.to, r.payload.by])).toEqual([
      ["draft", "submitted", "client"], ["submitted", "in_review", "staff"], ["in_review", "quoted", "staff"], ["quoted", "in_review", "client"],
    ]);
    const [q] = await sql`select payload from configuration_event where configuration_id = ${id(15)} and payload->>'to' = 'quoted'`;
    expect(q.payload.docEntry).toBe(15);
    const [o] = await sql`select payload from configuration_event where configuration_id = ${id(17)} and payload->>'to' = 'ordered'`;
    expect(o.payload).toMatchObject({ by: "sap", from: "accepted", entity: "Orders" });
    const [r] = await sql`select payload from configuration_event where configuration_id = ${id(20)} and payload->>'from' = 'quoted'`;
    expect(r.payload).toMatchObject({ to: "draft", by: "staff" });
  });

  test("an opt-out carries over only when every replaced type was off", async () => {
    const rows = await sql`select user_id, type from notification_optout where tenant_id = ${T} order by user_id, type`;
    expect(rows.map((r: { user_id: string; type: string }) => `${r.user_id}:${r.type}`)).toEqual([`${U1}:request.moved`]);
    const [n] = await sql`select type, params from notification where tenant_id = ${T}`;
    expect(n.type).toBe("project.moved");
    // the replacement's title names the step: an old bell row carries it too
    expect(n.params).toEqual({ name: "X", step: "draft" });
  });

  test("views and reports on status read step", async () => {
    const [mine] = await sql`select state from ui_view where tenant_id = ${T} and name = 'Mine quoted'`;
    // a quoted request whose quote was accepted is Accepted now: a Quoted filter keeps finding it
    expect(mine.state.filterValues).toEqual({ step: ["quoted", "accepted", "draft"], mine: ["yes"] });
    const [open] = await sql`select state from ui_view where tenant_id = ${T} and name = 'Open'`;
    expect(open.state.filterValues).toEqual({ cardCode: ["C1"], outcome: ["open"] });
    const [portal] = await sql`select state from ui_view where tenant_id = ${T} and table_id = 'portal:projects'`;
    expect(portal.state.filterValues).toEqual({ step: ["submitted"] });
    expect(portal.state.sortBy).toEqual([{ id: "step", desc: false }]);
    const stalled = await sql`select table_id from ui_view where tenant_id = ${T} and name = 'Stalled' and visibility = 'shared'`;
    expect(stalled.map((r: { table_id: string }) => r.table_id).sort()).toEqual(["configs", "requests"]);
    const [rep] = await sql`select definition from assistant_report where tenant_id = ${T}`;
    expect(rep.definition.datasets.d.from[0].filter[0]).toEqual({ field: "step", op: "eq", value: "draft" });
    expect(rep.definition.widgets[0].dimension).toBe("step");
    expect(rep.definition.filters[0].field).toBe("step");
  });

  test("the old columns and tables are gone; Beas is off", async () => {
    const cols = await sql`select column_name from information_schema.columns where table_name = 'configuration'`;
    const names = cols.map((c: { column_name: string }) => c.column_name);
    expect(names).not.toContain("status");
    expect(names).not.toContain("quote_response");
    const [t] = await sql`select to_regclass('config_project') as a, to_regclass('project_file') as b`;
    expect([t.a, t.b]).toEqual([null, null]);
    const [b] = await sql`select column_default from information_schema.columns where table_name = 'sap_connection' and column_name = 'beas'`;
    expect(b.column_default).toBe("false");
  });
});
