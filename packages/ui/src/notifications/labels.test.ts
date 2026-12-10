import { expect, test } from "bun:test";
import { footnotesOf } from "./labels.ts";

const t = (k: string) => ({ UI_DOC_QUOTATION: "Quotation", UI_NOTIF_REQUEST: "Request" })[k] ?? k;
const row = (type: string, params: Record<string, string | number | null>) =>
  ({ id: "n1", type, params, path: "/quotations/q1", createdAt: new Date(), read: false });

test("staff read the quotation and its customer; a request has a word, not a number", () => {
  expect(footnotesOf(row("quotation.comment", { quotationNum: 1234, companyName: "Fagor" }), t).slice(0, 2)).toEqual(["Quotation 1234", "Fagor"]);
  expect(footnotesOf(row("quotation.moved", { quotationNum: null, companyName: "Fagor" }), t).slice(0, 2)).toEqual(["Request", "Fagor"]);
  expect(footnotesOf(row("quotation.moved", { quotationNum: null, reference: "PO-8812" }), t)[0]).toBe("Request PO-8812");
});

test("a customer is never shown its own company", () => {
  const f = footnotesOf(row("quotation.client.comment", { quotationNum: null, companyName: "Fagor" }), t);
  expect(f).toHaveLength(2);
  expect(f[0]).toBe("Request");
  expect(f).not.toContain("Fagor");
});

test("a row about no quotation names none", () =>
  expect(footnotesOf(row("license.on", { license: "portal" }), t)).toHaveLength(1));
