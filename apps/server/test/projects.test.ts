import { describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { configModel, configuration, db } from "@confire/db";
import { router } from "../src/orpc/router.ts";
import { call, makeTenant, makeUser, onPipeline, tenantHeaders, TEST_MODEL } from "./harness.ts";

// Project folders (spec §5.1, §5.6): a name, an optional customer, the configurations filed in it. No step,
// no events. A project with a customer takes only that customer's configurations.

const codeOf = (p: Promise<unknown>) => p.then(() => "OK", (e: { code?: string }) => e.code);

async function world() {
  const t = await makeTenant();
  const u = await makeUser("member", t.tenantId);
  const staff = { context: { headers: tenantHeaders(t.slug, u.cookie) } };
  const [m] = await db.insert(configModel).values({ tenantId: t.tenantId, name: "M", definition: TEST_MODEL }).returning();
  const config = async (name: string, cardCode: string | null, v: Record<string, unknown> = {}) => (await db.insert(configuration).values(await onPipeline({
    tenantId: t.tenantId, modelId: m!.id, name, createdBy: u.userId, customer: cardCode ? { cardCode, cardName: cardCode } : null, ...v,
  })).returning())[0]!.id;
  const folderOf = async (id: string) => (await db.select({ p: configuration.projectId }).from(configuration).where(eq(configuration.id, id)))[0]!.p;
  return { ...t, u, staff, model: m!, config, folderOf };
}

describe("projects", () => {
  test("create with configurations, list, read, rename; delete leaves the configurations unfiled", async () => {
    const w = await world();
    const a = await w.config("A", "C1"), b = await w.config("B", "C1");
    const { id } = await call(router.projects.create, { name: "Line 4", customer: { cardCode: "C1", cardName: "Acme" }, configIds: [a, b] }, w.staff);
    expect(await w.folderOf(a)).toBe(id);
    const rows = (await call(router.projects.rows, { query: { select: [], filter: [], orderby: [] }, top: 10 }, w.staff)).rows;
    expect(rows).toMatchObject([{ id, name: "Line 4", cardName: "Acme", count: 2 }]);
    const one = await call(router.projects.get, { id }, w.staff);
    expect(one.project).toMatchObject({ name: "Line 4", cardCode: "C1" });
    expect(one.configurations.map((c) => [c.name, c.stepView.key])).toEqual([["A", "draft"], ["B", "draft"]]);
    // What Copy to → Quotation checks before the click, as on the configurations list.
    expect(one.configurations[0]).toMatchObject({ quotable: true, picked: "no", cardCode: "C1", docEntry: null });
    await call(router.projects.update, { id, name: "Line 4b" }, w.staff);
    expect((await call(router.projects.get, { id }, w.staff)).project.name).toBe("Line 4b");
    await call(router.projects.remove, { id }, w.staff);
    expect(await w.folderOf(a)).toBeNull();
    expect((await db.select().from(configuration).where(inArray(configuration.id, [a, b])))).toHaveLength(2);
  });

  test("the customer rule both ways; a configuration without a customer files anywhere", async () => {
    const w = await world();
    const a = await w.config("A", "C1"), other = await w.config("O", "C2"), none = await w.config("N", null);
    const { id } = await call(router.projects.create, { name: "P", customer: { cardCode: "C1", cardName: "Acme" } }, w.staff);
    expect(await codeOf(call(router.projects.add, { id, configIds: [a, other] }, w.staff))).toBe("BAD_REQUEST");
    expect(await w.folderOf(a)).toBeNull(); // all or nothing
    await call(router.projects.add, { id, configIds: [a, none] }, w.staff);
    const open = (await call(router.projects.create, { name: "Q", configIds: [other] }, w.staff)).id;
    expect(await codeOf(call(router.projects.update, { id: open, customer: { cardCode: "C1", cardName: "Acme" } }, w.staff))).toBe("BAD_REQUEST");
    await call(router.projects.unfile, { configIds: [a] }, w.staff);
    expect(await w.folderOf(a)).toBeNull();
  });

  test("New configuration files into a project; another tenant's project and a client's private draft are not found", async () => {
    const w = await world();
    const { id } = await call(router.projects.create, { name: "P" }, w.staff);
    const made = await call(router.configs.create, { modelId: w.model.id, name: "New", projectId: id }, w.staff);
    expect(await w.folderOf(made.id)).toBe(id);
    const draft = await w.config("Theirs", null, { portalCardCode: "C9" });
    expect(await codeOf(call(router.projects.add, { id, configIds: [draft] }, w.staff))).toBe("NOT_FOUND");
    const other = await world();
    expect(await codeOf(call(router.projects.get, { id }, other.staff))).toBe("NOT_FOUND");
    expect(await codeOf(call(router.configs.create, { modelId: other.model.id, name: "X", projectId: id }, other.staff))).toBe("NOT_FOUND");
  });
});
