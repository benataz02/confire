import { expect, test } from "bun:test";
import { mergeEntries, oneToOne, type Entry } from "./chapters.ts";
import type { TimelineDoc, TimelineEvent } from "./QuotationTimeline.tsx";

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

test("one flat feed, oldest first", () => {
  expect(mergeEntries(seq("created", "comment", "submitted", "quoted", "comment", "accepted"), undefined).map(kindOf))
    .toEqual(["created", "comment", "submitted", "→quoted", "comment", "→accepted"]);
});

// Local times: a document's date is a local day (parseIsoDate), so "the same day" is the viewer's.
const local = (h: number) => new Date(2026, 10, 4, h).toISOString();
const sameDay = () => [mv("quoted", local(10)), mv("accepted", local(11))];

test("same-day documents sort after the day's events", () => {
  const entries = mergeEntries(sameDay(), docs(doc("Quotations", "2026-11-04"), doc("Orders", "2026-11-04")));
  expect(entries.map(kindOf)).toEqual(["→quoted", "→accepted", "Orders"]);
});

test("SAP and Beas documents are entries of their own, by posting date", () => {
  const entries = mergeEntries(
    [mv("quoted", "2026-11-01T10:00:00Z")],
    docs(doc("Quotations", "2026-11-01"), doc("Orders", "2026-11-02"), doc("Workorder", "2026-11-02"), doc("DeliveryNotes", "2026-11-03"), doc("Invoices", "2026-11-04")),
  );
  expect(entries.map(kindOf)).toEqual(["→quoted", "Orders", "Workorder", "DeliveryNotes", "Invoices"]);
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
  expect(mergeEntries(seq("accepted", "revised", "quoted"), undefined).map(kindOf)).toEqual(["→accepted", "→quoted"]);
});

test("oneToOne: one person per side", () => {
  const by = (actorSide: "internal" | "external", actorName: string | null, kind = "comment") => ({ ...ev(kind, "2026-11-01T10:00:00Z"), actorSide, actorName });
  expect(oneToOne([by("external", "Ana"), by("internal", "Jon"), by("external", "Ana"), by("internal", null)])).toBe(true);
  expect(oneToOne([by("external", "Ana"), by("internal", "Jon"), by("internal", "Mia")])).toBe(false);
  expect(oneToOne([by("external", "Ana"), by("external", "Leo")])).toBe(false);
  expect(oneToOne(undefined)).toBe(true);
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
