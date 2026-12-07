import { expect, test } from "bun:test";
import { routeContext, threadInput } from "./routeContext.ts";

// What the panel tells the server about where it is: the deepest route match, and a configuration
// only on a configured block's page.

const m = (routeId: string, params: Record<string, string> = {}) => ({ routeId, params });

test("the deepest match wins", () => {
  expect(routeContext([m("__root__"), m("/$slug", { slug: "acme" }), m("/$slug/quotations/", { slug: "acme" })]))
    .toEqual({ routeId: "/$slug/quotations/", params: { slug: "acme" }, configId: null });
});

test("a configured block's page carries its configuration", () => {
  expect(routeContext([m("/$slug"), m("/$slug/quotations/$id_/configurations/$cid", { id: "q1", cid: "c1" })]).configId).toBe("c1");
});

test("a quotation's page, lists and the model builder carry none", () => {
  expect(routeContext([m("/$slug/quotations/$id", { id: "q1" })]).configId).toBeNull();
  expect(routeContext([m("/$slug/quotations/sap/$docEntry", { docEntry: "41" })]).configId).toBeNull();
  expect(routeContext([m("/$slug/reports/$id", { id: "r1" })]).configId).toBeNull();
  expect(routeContext([m("/$slug/models/$id", { id: "m1" })]).configId).toBeNull();
  expect(routeContext([])).toEqual({ routeId: "/", params: {}, configId: null });
});

test("a chat picked in the drawer wins over the page's", () => {
  expect(threadInput({ picked: "t9", configId: "p1", reportId: null, reportThread: undefined })).toEqual({ id: "t9" });
});
test("a configuration's page opens its configuration's chat", () => {
  expect(threadInput({ picked: null, configId: "p1", reportId: null, reportThread: undefined })).toEqual({ configId: "p1" });
});
test("a report's page opens its report's chat, and waits while the report loads", () => {
  expect(threadInput({ picked: null, configId: null, reportId: "r1", reportThread: "t1" })).toEqual({ id: "t1" });
  expect(threadInput({ picked: null, configId: null, reportId: "r1", reportThread: undefined })).toBeNull();
});
test("a report that cannot be read, or any other page, opens the latest general chat", () => {
  expect(threadInput({ picked: null, configId: null, reportId: "r1", reportThread: null })).toEqual({});
  expect(threadInput({ picked: null, configId: null, reportId: null, reportThread: undefined })).toEqual({});
});
