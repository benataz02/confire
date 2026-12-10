import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { cfl, keyFieldOf, keysToTokens, tokensToKeys } from "./cfl-configs.ts";
import { exists, findRow, probeRequest } from "./existence.ts";
import { fetchPage, sourceKey } from "./cfl-provider.ts";
import { canOpenRoute, entityPath, showLink } from "../shell/navigation.ts";
import type { CflFieldConfig } from "../types.ts";
import type { UiSource } from "../source.tsx";

test("the key is keyField, else the first column", () => {
  expect(keyFieldOf({ columns: [{ key: "Code" }, { key: "Name" }] })).toBe("Code");
  expect(keyFieldOf({ keyField: "PriceListNo", columns: [{ key: "Bitmap" }] })).toBe("PriceListNo");
  expect(keyFieldOf(cfl.priceLists())).toBe("PriceListNo");
});

test("a masterdata CFL starts the columns the parameter did not pick hidden, the key among them, the label never", () => {
  const t = { columns: ["Code", "Name", "Density", "Colour"], rows: [] };
  const hidden = (columns?: string[]) => cfl.masterdataQuery({ modelId: "m" }, { source: "query", table: "mat", columns }, t)
    .columns.filter((c) => c.hidden).map((c) => c.key);
  expect(hidden()).toEqual([]);
  expect(hidden(["Code", "Density"])).toEqual(["Colour"]);
  expect(hidden(["Density"])).toEqual(["Code", "Colour"]);
  expect(hidden([])).toEqual(["Code", "Density", "Colour"]);
});

test("N(): tokens become key values, blanks dropped; and back", () => {
  const d = cfl.customers();
  expect(tokensToKeys([{ CardCode: " C1 " }, { CardCode: "" }, { CardCode: "C2", CardName: "x" }], d)).toEqual(["C1", "C2"]);
  expect(keysToTokens(["C1", "C2"], d)).toEqual([{ CardCode: "C1" }, { CardCode: "C2" }]);
  expect(keysToTokens(undefined, d)).toEqual([]);
});

test("the probe is fixedFilters plus keyField eq value", () => {
  const cfg: CflFieldConfig = { dialogConfig: cfl.customers() };
  expect(probeRequest(cfg, " C1 ")).toEqual({
    filter: [
      { field: "CardType", op: "eq", value: "cCustomer" },
      { field: "CardCode", op: "eq", value: "C1" },
    ],
    // the help's columns, never the whole row: what the customer help may read without BP Read
    select: ["CardCode", "CardName", "City"],
  });
  // a numeric key stays a number
  expect(probeRequest({ dialogConfig: cfl.priceLists() }, 3).filter?.at(-1)).toEqual({ field: "PriceListNo", op: "eq", value: 3 });
});

/** A client whose every fetch answers `answer`. */
const client = (answer: () => Promise<unknown>) => {
  const qc = new QueryClient();
  qc.fetchQuery = (() => answer()) as typeof qc.fetchQuery;
  return qc;
};
const cfg: CflFieldConfig = { dialogConfig: cfl.items() };
// Never called: the stubbed fetchQuery answers before any queryFn could reach the backend.
const backend = {} as UiSource["client"];

test("a failed probe counts as exists; an empty answer is missing", async () => {
  const silence = console.warn;
  console.warn = () => {};
  try {
    expect(await exists(client(() => Promise.reject(new Error("agent down"))), backend, cfg, "A1")).toBe(true);
    expect(await findRow(client(() => Promise.reject(new Error("agent down"))), backend, cfg, "A1")).toBeUndefined();
  } finally {
    console.warn = silence;
  }
  expect(await exists(client(async () => ({ rows: [] })), backend, cfg, "A1")).toBe(false);
  expect(await findRow(client(async () => ({ rows: [{ ItemCode: "a1" }, { ItemCode: "A1", ItemName: "x" }] })), backend, cfg, "A1"))
    .toEqual({ ItemCode: "A1", ItemName: "x" });
});

test("the link shows only with somewhere to go, a value, and not for a key known missing", () => {
  const base = { link: true as const, dialogRoute: "/Items", value: "A1" };
  expect(showLink(base)).toEqual({ route: "/Items", action: undefined, target: "A1" });
  expect(showLink({ ...base, dialogRoute: undefined })).toBeNull(); // link: true needs a route
  expect(showLink({ ...base, value: "  " })).toBeNull();
  expect(showLink({ ...base, missingValue: "A1" })).toBeNull();
  expect(showLink({ ...base, canOpen: () => false })).toBeNull(); // a route this reader may not open
  expect(showLink({ link: { route: "/r", idField: "Id" }, value: "x", row: { Id: " 7 " } })?.target).toBe("7");
  expect(showLink({ link: undefined, value: "A1" })).toBeNull();
});

test("staff may open a SAP set's page; a portal buyer or viewer may not", () => {
  expect(canOpenRoute("/Quotations", "member")).toBe(true);
  expect(canOpenRoute("/Quotations", "admin")).toBe(true);
  expect(canOpenRoute("/Quotations", "owner")).toBe(true);
  expect(canOpenRoute("/Quotations", "buyer")).toBe(false);
  expect(canOpenRoute("/Quotations", "viewer")).toBe(false);
  expect(canOpenRoute("/Quotations", undefined)).toBe(false);
  expect(canOpenRoute("/quotations", "buyer")).toBe(true);
  expect(canOpenRoute("/configurations", "buyer")).toBe(true);
});

test("entityPath: <route>/<key>, trimmed; a composite key as JSON", () => {
  expect(entityPath("/Items", " A1 ")).toBe("/Items/A1");
  expect(entityPath("/Orders/", 12)).toBe("/Orders/12");
  expect(decodeURIComponent(entityPath("/X", { Code: "A", Line: 1 }))).toBe('/X/{"Code":"A","Line":1}');
});

test("a Beas source pages masterdata.queryPage: search, exact probe, offset cursor", async () => {
  const calls: unknown[] = [];
  const client = { masterdata: { queryPage: async (i: unknown) => { calls.push(i); return { columns: ["OperationId"], rows: [["A"]], nextSkip: 50 }; } } } as unknown as UiSource["client"];
  const src = cfl.beasOperations().source;
  const page = await fetchPage(client, src, { search: "aguj", searchFields: ["OperationId"], cursor: 50 });
  expect(page).toEqual({ rows: [{ OperationId: "A" }], next: 50, columns: ["OperationId"] });
  expect(calls[0]).toEqual({ target: "beas", query: { entitySet: "OperationsCatalog", orderby: "OperationId" }, search: "aguj", searchCols: ["OperationId"], cursor: 50 });
  await fetchPage(client, cfl.beasResources().source, { filter: [{ field: "ResourceId", op: "eq", value: "ACA" }] });
  expect(calls[1]).toMatchObject({ query: { entitySet: "Resource", orderby: "ResourceId", filter: "Active eq true" }, match: { col: "ResourceId", value: "ACA" } });
  expect(sourceKey(src)).toBe("beas:OperationsCatalog");
});

test("a rows source searches and matches in the browser", async () => {
  const src = { kind: "rows" as const, key: "ordered", rows: async () => [
    { ItemCode: "BI-120", ItemDescription: "Bisagra inox" }, { ItemCode: "TO-7", ItemDescription: "Tornillo" },
  ] };
  const client = {} as UiSource["client"];
  const codes = async (req: Parameters<typeof fetchPage>[2]) => (await fetchPage(client, src, req)).rows.map((r) => r.ItemCode);
  expect(await codes({ search: "INOX", searchFields: ["ItemCode", "ItemDescription"] })).toEqual(["BI-120"]);
  expect(await codes({ search: "to", searchFields: ["ItemCode"], mode: "startswith" })).toEqual(["TO-7"]);
  expect(await codes({ search: "o", searchFields: ["ItemCode"], mode: "startswith" })).toEqual([]);
  // the probe: keyField eq value
  expect(await codes(probeRequest({ dialogConfig: { title: "Item", source: src, columns: [{ key: "ItemCode" }], searchFields: [] } }, " TO-7 "))).toEqual(["TO-7"]);
  expect(sourceKey(src)).toBe("rows:ordered");
});
