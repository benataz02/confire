import { expect, test } from "bun:test";
import { journeyOf, lifecycleOf } from "@confire/db/lifecycle";
import { chaptersOf, mergeEntries, oneToOne, stepDates, type Entry } from "./chapters.ts";
import type { TimelineDoc, TimelineEvent } from "./QuotationTimeline.tsx";

// A quotation's chapters are its lifecycle's steps: `keys` are the progress bar's steps (journeyOf's labels), a
// `moved` event is the milestone of the step it entered, a SAP or Beas document the one of its fixed step.

const KEYS = journeyOf(lifecycleOf({ beas: false }), {
  step: "draft", clientPrivate: false, fromPortal: false, posted: false, entered: null, submitted: null,
}).labels.map((s) => s.key);

let n = 0;
const ev = (kind: string, iso: string, payload: unknown = null): TimelineEvent => ({
  id: `e${++n}`, at: new Date(iso), kind, actorSide: "internal", actorName: null, visibility: "external", note: null, payload,
});
const mv = (to: string, iso: string, extra: Record<string, unknown> = {}) => ev("moved", iso, { to, from: "x", by: "staff", ...extra });
const doc = (entity: string, docDate: string): TimelineDoc => ({ entity, docEntry: ++n, docNum: n, docDate, docTotal: 0, docStatus: "bost_Open" });
const docs = (quotation: TimelineDoc, ...chain: TimelineDoc[]) => ({ quotations: [{ quotation, chain, current: true }] });
const kindOf = (x: Entry) => (x.kind === "event" ? (x.e.kind === "moved" ? `→${(x.e.payload as { to: string }).to}` : x.e.kind) : x.d.entity);

/** Events one minute apart from a base time, in the order given: a step key is a move into it. */
const seq = (...steps: string[]) => steps.map((k, i) => {
  const iso = new Date(Date.UTC(2026, 10, 1, 9, i)).toISOString();
  return ["created", "comment", "revised", "submitted", "withdrawn"].includes(k) ? ev(k, iso) : mv(k, iso);
});

test("milestones open their chapter, everything else stays", () => {
  expect(KEYS).toEqual(["draft", "quoted", "accepted", "ordered", "delivered", "invoiced"]);
  const chapters = chaptersOf(mergeEntries(seq("created", "comment", "submitted", "quoted", "comment", "accepted"), undefined), KEYS);
  expect(chapters.map((c) => [c.step, c.entries.map(kindOf)])).toEqual([
    [0, ["created", "comment", "submitted"]],
    [1, ["→quoted", "comment"]],
    [2, ["→accepted"]],
  ]);
});

test("forward only: changes asked for, a reopen and a re-quote never repeat a chapter", () => {
  const chapters = chaptersOf(mergeEntries(seq(
    "submitted", "withdrawn", "submitted", "quoted", "draft", "quoted", "accepted", "draft", "comment", "quoted",
  ), undefined), KEYS);
  expect(chapters.map((c) => c.step)).toEqual([0, 1, 2]);
  expect(chapters[2]!.entries.map(kindOf)).toEqual(["→accepted", "→draft", "comment", "→quoted"]);
});

// Local times: a document's date is a local day (parseIsoDate), so "the same day" is the viewer's.
const local = (h: number) => new Date(2026, 10, 4, h).toISOString();
const sameDay = () => [mv("quoted", local(10)), mv("accepted", local(11))];

test("same-day documents sort after the day's events", () => {
  const chapters = chaptersOf(mergeEntries(sameDay(), docs(doc("Quotations", "2026-11-04"), doc("Orders", "2026-11-04"))), KEYS);
  expect(chapters.map((c) => c.step)).toEqual([1, 2, 3]);
  expect(kindOf(chapters.at(-1)!.entries.at(-1)!)).toBe("Orders");
});

test("SAP documents are their steps; a Beas work order its own when the bar has it", () => {
  const entries = mergeEntries(
    [mv("quoted", "2026-11-01T10:00:00Z")],
    docs(doc("Quotations", "2026-11-01"), doc("Orders", "2026-11-02"), doc("Workorder", "2026-11-02"), doc("DeliveryNotes", "2026-11-03"), doc("Invoices", "2026-11-04")),
  );
  expect(chaptersOf(entries, KEYS).map((c) => c.step)).toEqual([1, 3, 4, 5]);
  const withBeas = ["draft", "quoted", "ordered", "in_production", "delivered", "invoiced"];
  expect(chaptersOf(entries, withBeas).map((c) => c.step)).toEqual([1, 2, 3, 4, 5]);
});

const sent = (entity: string, docEntry: number, iso: string) => ev("document_sent", iso, { entity, docEntry, docNum: docEntry, fileId: "f", to: ["a@b.c"] });
const quotedOf = (docEntry: number, iso: string) => mv("quoted", iso, { docEntry, docNum: docEntry, value: 10 });

test("a quotation is its move into quoted: the SAP row is dropped, its document and its mail folded in", () => {
  const q = doc("Quotations", "2026-11-01");
  const quoted = quotedOf(q.docEntry, "2026-11-01T10:00:00Z");
  const mail = sent("Quotations", q.docEntry, "2026-11-01T10:00:05Z");
  expect(mergeEntries([quoted, mail], docs(q))).toEqual([{ at: quoted.at.getTime(), kind: "event", e: quoted, doc: q, sent: mail }]);
});

test("a re-quote in place: each send folds into the quoted move before it", () => {
  const [q1, s1, q2, s2] = [quotedOf(7, "2026-11-01T10:00:00Z"), sent("Quotations", 7, "2026-11-01T10:00:05Z"),
    quotedOf(7, "2026-11-02T10:00:00Z"), sent("Quotations", 7, "2026-11-02T10:00:05Z")];
  expect(mergeEntries([q1, s1, q2, s2], undefined).map((x) => [x.kind === "event" && x.e.id, x.sent?.id])).toEqual([[q1.id, s1.id], [q2.id, s2.id]]);
});

test("a mailed order is one entry at the send's time; a send with no document of ours stays an event", () => {
  const order = doc("Orders", "2026-11-03");
  const mail = sent("Orders", order.docEntry, "2026-11-03T08:00:00Z");
  const stray = sent("Invoices", 999, "2026-11-04T08:00:00Z");
  const entries = mergeEntries([mail, stray], docs(doc("Quotations", "2026-11-01"), order));
  expect(entries.map((x) => [kindOf(x), x.at, x.sent?.id])).toEqual([
    ["Orders", mail.at.getTime(), mail.id],
    ["document_sent", stray.at.getTime(), undefined],
  ]);
});

test("a revision is not shown", () => {
  expect(mergeEntries(seq("in_review", "revised", "quoted"), undefined).map(kindOf)).toEqual(["→in_review", "→quoted"]);
});

test("oneToOne: one person per side", () => {
  const by = (actorSide: "internal" | "external", actorName: string | null, kind = "comment") => ({ ...ev(kind, "2026-11-01T10:00:00Z"), actorSide, actorName });
  expect(oneToOne([by("external", "Ana"), by("internal", "Jon"), by("external", "Ana"), by("internal", null)])).toBe(true);
  expect(oneToOne([by("external", "Ana"), by("internal", "Jon"), by("internal", "Mia")])).toBe(false);
  expect(oneToOne([by("external", "Ana"), by("external", "Leo")])).toBe(false);
  expect(oneToOne(undefined)).toBe(true);
});

test("a fresh draft is one chapter", () => {
  const [created] = mergeEntries(seq("created"), undefined);
  expect(chaptersOf([created!], KEYS)).toEqual([{ step: 0, entries: [created!] }]);
  expect(chaptersOf(mergeEntries(undefined, undefined), KEYS)).toEqual([]);
});

test("stepDates: a step's date is its milestone's, a document's its posting day, no chapter none", () => {
  const events = seq("created", "comment", "quoted", "accepted");
  const dates = stepDates(chaptersOf(mergeEntries(events, docs(doc("Quotations", "2026-11-01"), doc("Orders", "2026-11-04T00:00:00Z"))), KEYS), KEYS.length);
  expect(dates).toHaveLength(6);
  expect(dates[1]).toBe(events[2]!.at.getTime());
  expect(dates[2]).toBe(events[3]!.at.getTime());
  expect(dates[3]).toBe(new Date(2026, 10, 4).getTime()); // local day, read off the string
  expect([dates[4], dates[5]]).toEqual([undefined, undefined]);
});

test("a document's move is its SAP document's one entry, on the document's day, with the mail that sent it", () => {
  const order = doc("Orders", "2026-11-04");
  // Found by a SAP read two days late; the order's mail went out before Confire noticed.
  const mail = ev("document_sent", local(15), { entity: "Orders", docEntry: order.docEntry });
  const late = mv("ordered", new Date(2026, 10, 6, 9).toISOString(), { by: "sap", entity: "Orders", docEntry: order.docEntry, docNum: order.docNum, docDate: order.docDate });
  const entries = mergeEntries([...sameDay(), mail, late], docs(doc("Quotations", "2026-11-04"), order));
  const x = entries.find((e) => e.kind === "event" && e.e.id === late.id)!;
  expect(x).toMatchObject({ kind: "event", doc: order, sent: mail });
  expect(entries.filter((e) => e.kind === "doc" && e.d.entity === "Orders")).toHaveLength(0);
  expect(new Date(x.at).getDate()).toBe(4); // the send's time, not the read's
  const chapters = chaptersOf(entries, KEYS);
  expect(chapters.map((c) => c.step)).toEqual([1, 2, 3]);
  expect(stepDates(chapters, KEYS.length)[3]).toBe(new Date(2026, 10, 4).getTime());
  // SAP unreachable: the event still draws, on its document's day.
  expect(mergeEntries([late], undefined)[0]).toMatchObject({ kind: "event", doc: undefined });
});

test("a reclamation closing is an event at its own time, not its document's entry", () => {
  const order = doc("Orders", "2026-11-04");
  const ordered = mv("ordered", local(9), { by: "sap", entity: "Orders", docEntry: order.docEntry, docDate: order.docDate });
  const closed = mv("ordered", new Date(2026, 10, 20, 9).toISOString(), { from: "reclamation", by: "sap", entity: "Orders", docEntry: order.docEntry, docDate: order.docDate });
  const entries = mergeEntries([ordered, closed], docs(doc("Quotations", "2026-11-01"), order));
  expect(entries.map((x) => [x.kind === "event" && x.e.id, x.at])).toEqual([[ordered.id, expect.any(Number)], [closed.id, closed.at.getTime()]]);
});
