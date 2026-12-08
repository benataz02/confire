import { expect, test } from "bun:test";
import { nextReplies, type ReplyView } from "./replies.ts";

// Quick replies are worked out from the page's own state, so they never suggest what it contradicts.

const t = (k: string) => k;
const view = (p: Partial<{ missing: unknown[]; rows: unknown[]; pick: number | null; canEdit: boolean }> = {}): ReplyView => ({
  missing: (p.missing ?? []) as ReplyView["missing"],
  candidates: { rows: (p.rows ?? []) as ReplyView["candidates"]["rows"] },
  selection: { pick: p.pick ?? null },
  canEdit: p.canEdit ?? true,
});

test("what is missing is the question card's while it asks; past it, a reply asks the model", () => {
  expect(nextReplies({ kind: "configure", view: view({ missing: [{ code: "x" }] }), asking: true }, t)).not.toContain("ASSISTANT_REPLY_MISSING");
  expect(nextReplies({ kind: "configure", view: view({ missing: [{ code: "table_empty" }] }) }, t)[0]).toBe("ASSISTANT_REPLY_MISSING");
});

test("designs with none picked offer to show them; a pick, or a lone design, offers the quotation", () => {
  expect(nextReplies({ kind: "configure", view: view({ rows: [{}, {}] }) }, t)).toContain("ASSISTANT_REPLY_CANDIDATES");
  const picked = nextReplies({ kind: "configure", view: view({ rows: [{}, {}], pick: 1 }) }, t);
  expect(picked).toContain("ASSISTANT_REPLY_QUOTE");
  expect(picked).not.toContain("ASSISTANT_REPLY_CANDIDATES");
  const lone = nextReplies({ kind: "configure", view: view({ rows: [{}] }) }, t);
  expect(lone).toContain("ASSISTANT_REPLY_QUOTE");
  expect(lone).not.toContain("ASSISTANT_REPLY_CANDIDATES");
});

test("a quoted configuration never offers 'Prepare the quotation'", () => {
  expect(nextReplies({ kind: "configure", view: view({ rows: [{}], pick: 0, canEdit: false }) }, t)).not.toContain("ASSISTANT_REPLY_QUOTE");
});

test("never more than 4; general pages have their own; no view yet, nothing page-specific", () => {
  expect(nextReplies({ kind: "configure", view: view({ missing: [{}], rows: [{}, {}], pick: 0 }) }, t).length).toBeLessThanOrEqual(4);
  expect(nextReplies({ kind: "general" }, t)).toEqual(["ASSISTANT_REPLY_WAITING", "ASSISTANT_REPLY_REQUESTS"]);
  expect(nextReplies({ kind: "configure" }, t)).toEqual(["ASSISTANT_REPLY_SIMILAR"]);
  expect(nextReplies({ kind: "model" }, t)).toEqual([]);
});

test("a report's chat offers no quick replies: the report and its chips are the next step", () => {
  expect(nextReplies({ kind: "report" }, (k) => k)).toEqual([]);
});
