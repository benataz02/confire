import { expect, test } from "bun:test";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { MutationCache, QueryClient } from "@tanstack/react-query";
import { afterSapWrite } from "./freshness.ts";

// Query utils over a client that is never called: only the keys matter here.
const never: unknown = new Proxy(() => {}, { get: () => never, apply: () => Promise.resolve({}) });
const orpc = createTanstackQueryUtils(never as never, { path: [] }) as never as Parameters<typeof afterSapWrite>[1];

const refreshedBy = (proc: { mutationOptions(): object }) => {
  const qc = new QueryClient();
  const seen: string[] = [];
  qc.invalidateQueries = (async (f?: { queryKey?: unknown[] }) => { seen.push((f?.queryKey?.[0] as string[]).join(".")); }) as never;
  afterSapWrite(qc, orpc, new MutationCache().build(qc, proc.mutationOptions() as never));
  return seen.sort();
};

test("an SAP write made here refreshes the lists, the record walk, the progress and the documents at once", () => {
  const all = ["entities.neighbor", "entities.rows", "quotations.progress", "quotations.timeline.documents"];
  const o = orpc as never as Record<string, Record<string, { mutationOptions(): object }>>;
  expect(refreshedBy(o.quotations!.post!)).toEqual(all);
  expect(refreshedBy(o.quotations!.update!)).toEqual(all);
  expect(refreshedBy(o.b1!.post!)).toEqual(all);
  expect(refreshedBy(o.b1!.postMany!)).toEqual(all);
  expect(refreshedBy(o.entities!.update!)).toEqual(all);
  expect(refreshedBy(o.entities!.copy!)).toEqual(all);
});

test("a write that touches no SAP document refreshes nothing here", () => {
  const o = orpc as never as Record<string, Record<string, { mutationOptions(): object }>>;
  expect(refreshedBy(o.configs!.update!)).toEqual([]);
  expect(refreshedBy(o.quotations!.patch!)).toEqual([]);
});
