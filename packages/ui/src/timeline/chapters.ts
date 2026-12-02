import type { TimelineDoc, TimelineDocuments, TimelineEvent } from "./ProjectTimeline.tsx";
import { parseIsoDate } from "../format/format.ts";
import { FIXED_DOC } from "./stepView.ts";

// The timeline's entries and chapters (client-project-page spec, "Chapters"; pipelines spec §5.4): pure,
// so the rules are tested without a browser. A chapter is a step of the progress bar (`keys`); entries are
// walked oldest first under a running step that only moves forward, so rework, a withdraw or a declined
// quote never repeats a chapter.

/** One line of the feed. A quotation is its move into `quoted`, and an order, work order, delivery or
 *  invoice that moved the configuration is its `moved` event (`by: "sap"`), each with the SAP document when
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

/** A SAP or Beas document's fixed step; a quotation is its `quoted` move instead. */
const DOC_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(FIXED_DOC).filter(([k]) => k !== "quoted").map(([k, d]) => [d.entity, k]),
);
const dayEnd = (iso: string | undefined) => { const day = parseIsoDate(iso ?? "")?.getTime(); return day ? day + DAY - 1 : undefined; };

/** The configuration's events and its SAP documents as one feed, oldest first, one entry per document: the
 *  SAP row of a quotation would repeat its move into `quoted`, and a mailed document folds its
 *  `document_sent` in (a quotation's into the latest `quoted` at or before the send, as a re-quote in place
 *  sends again). A revision is not shown: the configuration page has the inputs, the conversation is what
 *  was said. A document nobody mailed has a posting date, not a time: it sorts after its day's events. */
export function mergeEntries(events: TimelineEvent[] | undefined, documents: TimelineDocuments | undefined): Entry[] {
  const quotations = new Map((documents?.quotations ?? []).map((q) => [q.quotation.docEntry, q.quotation]));
  // By entity and DocEntry: an order two of the configuration's quotations went into is one entry.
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

/** One person on each side and nobody reassigned: a name on every entry would only repeat itself. */
export function oneToOne(events: TimelineEvent[] | undefined): boolean {
  const all = events ?? [];
  return !all.some((e) => e.kind === "assigned") && (["internal", "external"] as const)
    .every((side) => new Set(all.filter((e) => e.actorSide === side && e.actorName).map((e) => e.actorName)).size <= 1);
}

/** `step` is an index into the bar's keys. */
export type Chapter = { step: number; entries: Entry[] };

/** The bar step an entry is a milestone of; undefined for everything that stays in the running chapter. */
function milestoneOf(x: Entry, keys: readonly string[]): number | undefined {
  const key = x.kind === "doc" ? DOC_KEY[x.d.entity] : x.e.kind === "moved" ? ref(x.e).to : undefined;
  const i = key ? keys.indexOf(key) : -1;
  return i < 0 ? undefined : i;
}

/** Entries oldest first in; non-empty chapters out, ascending, each step at most once. */
export function chaptersOf(entries: Entry[], keys: readonly string[]): Chapter[] {
  const chapters: Chapter[] = [];
  let step = 0;
  for (const x of entries) {
    step = Math.max(step, milestoneOf(x, keys) ?? 0);
    const last = chapters.at(-1);
    if (last?.step === step) last.entries.push(x);
    else chapters.push({ step, entries: [x] });
  }
  return chapters;
}

/** The bar's date per step (epoch ms, `n` of them): its chapter's first entry — the move or document that
 *  opened it — undefined for a step with no chapter. So "Submitted" is the day it was sent, not the draft's
 *  creation. A document's is its posting day, read off the string (not its sort key). */
export function stepDates(chapters: Chapter[], n: number): (number | undefined)[] {
  const out: (number | undefined)[] = Array(n).fill(undefined);
  for (const c of chapters) {
    const x = c.entries[0]!;
    const docDate = x.kind === "doc" ? x.d.docDate : isDocMove(x.e) ? ref(x.e).docDate : undefined;
    out[c.step] = docDate !== undefined ? parseIsoDate(docDate)?.getTime() : x.at;
  }
  return out;
}
