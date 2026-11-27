import { expect, test } from "bun:test";
import { parseRecent } from "./searchRecent.ts";

// The search's recent hits, kept in localStorage: what was stored under a scope that went (Chats, SAP)
// must not come back.

const SCOPES = new Set(["pages", "configs"]);

test("recent hits from a removed scope are dropped", () => {
  const raw = JSON.stringify([
    { text: "Cabinet", icon: "ai", to: "/assistant/t1", scope: "chats" },
    { text: "Quotation 12", icon: "sales-quote", to: "/b1/Quotations/12", scope: "b1" },
    { text: "Quotations", icon: "sales-quote", to: "/b1/Quotations", scope: "pages" },
    { text: "Cabinet A", icon: "sales-quote", to: "/configurations/c1", scope: "configs" },
  ]);
  expect(parseRecent(raw, SCOPES).map((r) => r.to)).toEqual(["/b1/Quotations", "/configurations/c1"]);
});
test("broken JSON or a broken entry reads as nothing", () => {
  expect(parseRecent("{", SCOPES)).toEqual([]);
  expect(parseRecent(JSON.stringify([{ text: 1 }]), SCOPES)).toEqual([]);
  expect(parseRecent(null, SCOPES)).toEqual([]);
});
