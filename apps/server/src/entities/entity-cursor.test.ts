import { describe, expect, test } from "bun:test";
process.env.BETTER_AUTH_SECRET ??= "test-key-for-cursor-sealing-min-length";
const { readRows, MAX_QUERY } = await import("./entity-read.ts");

// The list cursor is B1's own @odata.nextLink, encrypted. These cover the reason it is sealed
// rather than sent as-is: readNext will fetch any URL under the Service Layer base, so an
// unsealed cursor could be replayed against a different list than the one that issued it.

const schema = {
  name: "Orders", label: "Orders", keys: ["DocEntry"],
  fields: [
    { name: "DocEntry", kind: "number", edmType: "Edm.Int32" },
    { name: "CardCode", kind: "string", edmType: "Edm.String" },
  ],
} as never;

const query = { select: [], filter: [], orderby: [] };
const internal = { tenantId: "t1", key: "internal" };
const other = { tenantId: "t1", key: "other" };

/** A transport that answers one page and records what it was asked for. */
const fake = (nextLink?: string) => {
  const seen: { entitySet?: string; query?: unknown; nextLink?: string; maxPageSize?: number }[] = [];
  const b1 = {
    readEntitySet: async (entitySet: string, query: unknown) => {
      seen.push({ entitySet, query });
      return { status: 200, data: { value: [{ DocEntry: 1 }], ...(nextLink ? { "@odata.nextLink": nextLink } : {}) } };
    },
    readNext: async (link: string, maxPageSize?: number) => {
      seen.push({ nextLink: link, maxPageSize });
      return { status: 200, data: { value: [{ DocEntry: 2 }] } };
    },
  } as never;
  return { b1, seen };
};

describe("list paging cursor", () => {
  test("page 1 asks for a page size, never a $top, and seals the nextLink it gets back", async () => {
    const { b1, seen } = fake("Orders?$skip=100");
    const page = await readRows(b1, schema, "Orders", { query, pageSize: 100, count: true }, internal);
    const q = seen[0]!.query as Record<string, unknown>;
    expect(q.maxPageSize).toBe(100);
    expect(q.top).toBeUndefined(); // $top would suppress @odata.nextLink
    expect(q.count).toBe(true);
    expect(page.nextCursor).toBeString();
    expect(page.nextCursor).not.toContain("Orders"); // opaque: the URL is not readable
  });

  test("the last page has no cursor", async () => {
    const { b1 } = fake(undefined);
    const page = await readRows(b1, schema, "Orders", { query, pageSize: 100 }, internal);
    expect(page.nextCursor).toBeUndefined();
  });

  test("a cursor round-trips to readNext, carrying the page size so page 2 isn't 20 rows", async () => {
    const { b1, seen } = fake("Orders?$skip=100");
    const first = await readRows(b1, schema, "Orders", { query, pageSize: 100 }, internal);
    await readRows(b1, schema, "Orders", { query, pageSize: 100, cursor: first.nextCursor }, internal);
    expect(seen[1]).toEqual({ nextLink: "Orders?$skip=100", maxPageSize: 100 });
  });

  test("a cursor sealed for one list cannot be replayed as another", async () => {
    const { b1 } = fake("Orders?$skip=100");
    const first = await readRows(b1, schema, "Orders", { query, pageSize: 100 }, internal);
    await expect(
      readRows(b1, schema, "Orders", { query, pageSize: 100, cursor: first.nextCursor }, other),
    ).rejects.toThrow("does not belong to this list");
  });

  test("a cursor is bound to its entity set and its tenant", async () => {
    const { b1 } = fake("Orders?$skip=100");
    const first = await readRows(b1, schema, "Orders", { query, pageSize: 100 }, internal);
    await expect(
      readRows(b1, schema, "Invoices", { query, pageSize: 100, cursor: first.nextCursor }, internal),
    ).rejects.toThrow("does not belong to this list");
    await expect(
      readRows(b1, schema, "Orders", { query, pageSize: 100, cursor: first.nextCursor }, { tenantId: "t2", key: "internal" }),
    ).rejects.toThrow("does not belong to this list");
  });

  test("an empty select is not sent, and a collection on the row is dropped", async () => {
    const withLines = {
      ...schema,
      fields: [...schema.fields, { name: "DocumentLines", kind: "collection", edmType: "Collection(DocumentLine)" }],
    } as never;
    let sent: { select?: string[] } | undefined;
    const b1 = {
      readEntitySet: async (_entity: string, query: { select?: string[] }) => {
        sent = query;
        return { status: 200, data: { value: [{ DocEntry: 1, CardCode: "C1", DocumentLines: [{ LineNum: 0 }] }] } };
      },
    } as never;
    const page = await readRows(b1, withLines, "Orders", { query, pageSize: 20 }, internal);
    expect(sent?.select).toBeUndefined();
    expect(page.rows[0]).toEqual({ DocEntry: 1, CardCode: "C1" });
  });

  test("a forged or tampered cursor fails closed", async () => {
    const { b1 } = fake("Orders?$skip=100");
    await expect(
      readRows(b1, schema, "Orders", { query, pageSize: 100, cursor: "Orders?$skip=0" }, internal),
    ).rejects.toThrow("Invalid page cursor");
  });

  test("a query string over the Service Layer's limit is split by its longest `in`, and paged across", async () => {
    const codes = Array.from({ length: 90 }, (_, i) => `MP_AI_304_BA_BRILLO_${i}`);
    const filter = [{ field: "CardCode", op: "in" as const, value: [...codes, codes[0]!] }];
    const seen: { link: string; size?: number }[] = [];
    // Each link answers the codes in its filter as rows, in pages of the asked size.
    const b1 = {
      readNext: async (link: string, size = 20) => {
        seen.push({ link, size });
        expect(link.length - "Orders?".length).toBeLessThanOrEqual(MAX_QUERY + 20);
        const all = [...decodeURIComponent(link).matchAll(/CardCode eq '([^']+)'/g)].map((m) => m[1]!);
        const skip = Number(/\$skip=(\d+)/.exec(link)?.[1] ?? 0);
        const base = link.replace(/&\$skip=\d+/, "").replace(/&\$count=true/, "");
        const value = all.slice(skip, skip + size).map((CardCode) => ({ CardCode }));
        return { status: 200, data: {
          value, ...(link.includes("$count=true") ? { "@odata.count": all.length } : {}),
          ...(skip + size < all.length ? { "@odata.nextLink": `${base}&$skip=${skip + size}` } : {}),
        } };
      },
    } as never;
    const q = { ...query, filter };
    const got: unknown[] = [];
    let page = await readRows(b1, schema, "Orders", { query: q, pageSize: 50, count: true }, internal);
    expect(page.total).toBe(90);
    expect(page.rows).toHaveLength(50);
    for (;;) {
      got.push(...page.rows.map((r) => r.CardCode));
      if (!page.nextCursor) break;
      page = await readRows(b1, schema, "Orders", { query: q, pageSize: 50, cursor: page.nextCursor }, internal);
    }
    expect(got).toEqual(codes); // every code once, in order
  });
});
