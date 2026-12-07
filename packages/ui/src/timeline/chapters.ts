import type { TimelineDoc, TimelineDocuments, TimelineEvent } from "./QuotationTimeline.tsx";
import { parseIsoDate } from "../format/format.ts";

// The timeline's entries (quotations spec §5.4): pure, so the rules are tested without a browser.

/** One line of the feed. A quotation is its move into `quoted`, and an order, work order, delivery or
 *  invoice that moved the quotation is its `moved` event (`by: "sap"`), each with the SAP document when
 *  the fenced read found it (`doc`, for Open and Preview); any other SAP document is its own entry. Each
 *  carries the `document_sent` that mailed it (`sent`), so a document is one entry. */
export type Entry =
  | { at: number; kind: "event"; e: TimelineEvent; sent?: TimelineEvent; doc?: TimelineDoc }
  | { at: number; kind: "doc"; d: TimelineDoc; sent?: TimelineEvent };

const DAY = 86_400_000;

type Moved = { to?: string; from?: string; by?: string; entity?: string; docEntry?: number; docDate?: string };
const ref = (e: TimelineEvent) => (e.payload ?? {}) as Moved;
const isQuoted = (e: TimelineEvent) => e.kind === "moved" && ref(e).to === "quoted";
/** A SAP or Beas document's move: the document is the entry. A reclamation closing is not: it names the
 *  document it drops back to, which already had its own entry. */
export const isDocMove = (e: TimelineEvent) => e.kind === "moved" && ref(e).by === "sap" && !!ref(e).entity && ref(e).from !== "reclamation";

const dayEnd = (iso: string | undefined) => { const day = parseIsoDate(iso ?? "")?.getTime(); return day ? day + DAY - 1 : undefined; };

/** The quotation's events and its SAP documents as one feed, oldest first, one entry per document: the
 *  SAP row of a quotation would repeat its move into `quoted`, and a mailed document folds its
 *  `document_sent` in (a quotation's into the latest `quoted` at or before the send, as a re-quote in place
 *  sends again). A block's revision is not shown: its configuration page has the inputs, the conversation is what
 *  was said. A document nobody mailed has a posting date, not a time: it sorts after its day's events. */
export function mergeEntries(events: TimelineEvent[] | undefined, documents: TimelineDocuments | undefined): Entry[] {
  const quotations = new Map((documents?.quotations ?? []).map((q) => [q.quotation.docEntry, q.quotation]));
  // By entity and DocEntry: an order two of the quotation's SAP quotations (a re-quote) went into is one entry.
  const docs = new Map<string, Entry & { kind: "doc" }>();
  for (const d of (documents?.quotations ?? []).flatMap((q) => q.chain))
    docs.set(`${d.entity}:${d.docEntry}`, { at: dayEnd(d.docDate) ?? 0, kind: "doc", d }); // local day's end; unparsable: first
  const quoted = new Map<number | undefined, Entry & { kind: "event" }>();
  // A document's move stands in for its SAP document's entry: what a `document_sent` folds into.
  const moves = new Map<string, Entry & { kind: "event" }>();
  const out: Entry[] = [];
  for (const e of [...(events ?? [])].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())) {
    const at = new Date(e.at).getTime();
    if (e.kind === "revised") continue;
    if (isQuoted(e)) {
      const x = { at, kind: "event" as const, e, doc: quotations.get(ref(e).docEntry!) };
      quoted.set(ref(e).docEntry, x);
      out.push(x);
      continue;
    }
    if (isDocMove(e)) {
      // On the document's day (or its send's time), not when Confire learned of it: a SAP read may be days late.
      const key = `${ref(e).entity}:${ref(e).docEntry}`;
      const d = docs.get(key);
      docs.delete(key);
      const x = { at: d?.at ?? dayEnd(ref(e).docDate) ?? at, kind: "event" as const, e, doc: d?.d, sent: d?.sent };
      moves.set(key, x);
      out.push(x);
      continue;
    }
    if (e.kind === "document_sent") {
      const { entity, docEntry } = ref(e);
      const key = `${entity}:${docEntry}`;
      const host = entity === "Quotations" ? quoted.get(docEntry) : moves.get(key) ?? docs.get(key);
      if (host && !host.sent) {
        host.sent = e;
        if (entity !== "Quotations") host.at = at; // a send has a time; the posting date does not
        continue;
      }
    }
    out.push({ at, kind: "event", e });
  }
  return [...out, ...docs.values()].sort((a, b) => a.at - b.at);
}

/** One person on each side: a name on every entry would only repeat itself. */
export function oneToOne(events: TimelineEvent[] | undefined): boolean {
  const all = events ?? [];
  return (["internal", "external"] as const)
    .every((side) => new Set(all.filter((e) => e.actorSide === side && e.actorName).map((e) => e.actorName)).size <= 1);
}
