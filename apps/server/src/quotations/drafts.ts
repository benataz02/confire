import { ORPCError } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  db, configuration, portalCompany, quotation, DraftHeaderPatchZ, DraftLineZ, PortalHeaderZ, QuotationHeaderZ,
  type DraftHeaderPatch, type DraftLine, type QuotationDraft, type QuotationHeader,
} from "@confire/db";
import {
  assertWritable, createQuotation, dbNow, listFieldsOf, lockWritable, staffVisible, stillWritable, type Actor,
} from "../lifecycle/lifecycle.ts";
import { loadModel } from "../configurator/config-project.ts";
import { CONFIG_UDF } from "../configurator/config-quote.ts";
import { agentRequester, DirectTransport } from "@confire/b1";
import { agentTarget, tenantConnector, viaB1 } from "../sap/b1.ts";
import { salesPersonOf } from "../views/ui-views.ts";
import { copyName } from "../platform/copy-name.ts";
import { t, type TextKey } from "../platform/i18n/index.ts";

// A quotation while it is Confire's (spec 2026-12-06-quotations-design.md §5.1, §5.2): its draft — a header
// with SAP's field names and typed lines — and its configured blocks' rows. The ONLY writer of `quotation.draft`
// and the list fields before posting, and of `configuration` rows' create and remove; a block's content is the
// configurator's procedures', its step lifecycle.ts'. Postgres only, but for one read on creation and the copy
// of a posted quotation: a down SAP agent never stops drafting (§2).
//
// Every write checks `assertWritable`, locks the quotation where it found it (`lockWritable`), and stamps
// `updated_at` in the same statement as its own change.

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** A new draft's dates: today, valid 30 days. ponytail: UTC days; the tenant's time zone if a draft made
 *  past midnight in Spain dated yesterday ever matters. */
export const freshDates = () => ({ DocDate: isoDay(new Date()), DocDueDate: isoDay(new Date(Date.now() + 30 * 86_400_000)) });

export const bad = (key: TextKey, ...args: (string | number)[]) => new ORPCError("BAD_REQUEST", { message: t(key, ...args) });
export const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "header"}: ${i.message}`).join("; ");

/** A new block's row: its model at the given batch quantities, else the model's defaults. One shape for a block
 *  added to a draft and one a draft starts with. */
const blockRow = (tenantId: string, quotationId: string, actor: Actor, model: { id: string; definition: { batchDefaults: number[] } },
  o: { name: string; batches?: number[] }, id?: string) => ({
  ...(id ? { id } : {}), tenantId, quotationId, modelId: model.id, name: o.name,
  batches: o.batches ?? model.definition.batchDefaults, createdBy: actor.userId,
});

/** How long creating a draft waits for its one optional SAP read. The agent's default bound (70 s) is for reads
 *  a page needs; a hung agent must not hold up New quotation (§2), so past this the draft goes without. */
const PARTNER_TIMEOUT_MS = 4_000;

/** The business partner's name and default sales employee, from one SAP read; nothing when SAP does not answer
 *  in time (SAP's -1 is "none"). */
async function partnerOf(tenantId: string, cardCode: string): Promise<{ CardName?: string; SalesPersonCode?: number }> {
  try {
    const a = await agentTarget(tenantId);
    const b1 = new DirectTransport(agentRequester({ ...a, timeoutMs: PARTNER_TIMEOUT_MS }, "b1"), a.companyDb ?? null);
    const bp = (await b1.readEntity("BusinessPartners", cardCode, { select: ["CardName", "SalesPersonCode"] })).data as Record<string, unknown>;
    return {
      ...(typeof bp.CardName === "string" ? { CardName: bp.CardName } : {}),
      ...(typeof bp.SalesPersonCode === "number" && bp.SalesPersonCode >= 0 ? { SalesPersonCode: bp.SalesPersonCode } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * A new draft (§5.5): dated today, valid 30 days. A customer's is its seat's company's (lifecycle.ts'
 * createQuotation fences it), named as the portal knows the company, with the customer's default sales
 * employee from SAP. Staff's starts with the creator's own sales employee, and the customer's SAP name when
 * one is given (else `cardName`, the caller's own name for it, e.g. the CRM's). Which side it is comes from the
 * actor, never from the caller. `block`: its first line, a
 * configured block of that model, made in the same transaction (the assistant's and MCP's start: never a draft
 * left empty by a block that failed). The caller has checked the Configurator.
 */
export async function createDraft(
  tenantId: string, actor: Actor, o: { cardCode?: string; cardName?: string; block?: { modelId: string; name: string } } = {}, via?: "assistant" | "mcp",
): Promise<{ id: string; configId?: string }> {
  const header: QuotationHeader = { ...freshDates() };
  if (actor.side === "external") {
    if (!actor.cardCode || (o.cardCode !== undefined && o.cardCode !== actor.cardCode)) throw new ORPCError("FORBIDDEN");
    const [company] = await db.select({ cardName: portalCompany.cardName }).from(portalCompany)
      .where(and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, actor.cardCode))).limit(1);
    const bp = await partnerOf(tenantId, actor.cardCode);
    Object.assign(header, { CardCode: actor.cardCode, CardName: company?.cardName ?? bp.CardName, SalesPersonCode: bp.SalesPersonCode });
  } else {
    const [sp, bp] = await Promise.all([
      salesPersonOf(tenantId, actor.userId), o.cardCode ? partnerOf(tenantId, o.cardCode) : Promise.resolve({ CardName: undefined }),
    ]);
    Object.assign(header, { CardCode: o.cardCode, CardName: bp.CardName ?? (o.cardCode ? o.cardName : undefined), SalesPersonCode: sp });
  }
  if (!o.block) return createQuotation(tenantId, actor, { draft: { header, lines: [] } }, via);
  const block = o.block;
  const model = await loadModel(tenantId, block.modelId);
  if (actor.side === "external" && !model.portal) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
  return db.transaction(async (tx) => {
    // The block's id first: its line is in the draft the quotation is inserted with.
    const configId = crypto.randomUUID();
    const { id } = await createQuotation(tenantId, actor, { draft: { header, lines: [{ kind: "block", configId }] } }, via, tx);
    await tx.insert(configuration).values(blockRow(tenantId, id, actor, model, block, configId));
    return { id, configId };
  });
}

/**
 * Edit a draft: header fields merged over the stored ones, `lines` replacing the array whole. Its block lines
 * must be this quotation's blocks, each once — a block goes with `removeBlock`, never by leaving its line out
 * (its configuration would be orphaned). The list fields are rewritten from the header in the same UPDATE. A
 * customer edits NumAtCard and Comments only, and types no price; a portal quotation's CardCode never changes.
 * `expectUpdatedAt`: the quotation the caller read — any write since is a CONFLICT, not lost under this one.
 */
export async function patchDraft(tenantId: string, id: string, actor: Actor, patch: {
  header?: DraftHeaderPatch; lines?: DraftLine[]; expectUpdatedAt: Date;
}): Promise<{ updatedAt: Date }> {
  const external = actor.side === "external";
  // What is stored is what parsed, never the caller's object as given.
  let patchHeader: DraftHeaderPatch | undefined;
  let lines: DraftLine[] | undefined;
  if (patch.header) {
    const r = (external ? PortalHeaderZ.strict() : DraftHeaderPatchZ).safeParse(patch.header);
    if (!r.success) throw bad("PATCH_NOT_EDITABLE", issues(r.error));
    patchHeader = r.data;
  }
  if (patch.lines) {
    const r = z.array(DraftLineZ).max(500).safeParse(patch.lines);
    if (!r.success) throw bad("PATCH_NOT_ACCEPTED", issues(r.error));
    lines = r.data;
    const priced = lines.findIndex((l) => l.kind !== "block" && l.UnitPrice !== undefined);
    if (external && priced >= 0) throw bad("PATCH_NOT_EDITABLE", `${priced + 1}: UnitPrice`);
  }
  const w = await assertWritable(tenantId, id, actor);
  if (w.posted) throw bad("DRAFT_POSTED");
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    if (!row.draft) throw bad("DRAFT_POSTED");
    if (row.updatedAt.getTime() !== patch.expectUpdatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
    // A null clears the field: it leaves the stored header.
    const header = Object.fromEntries(Object.entries({ ...row.draft.header, ...patchHeader }).filter(([, v]) => v !== null)) as QuotationHeader;
    if (patchHeader?.CardCode !== undefined && patchHeader.CardCode !== (row.draft.header.CardCode ?? null)) {
      if (row.fromPortal) throw bad("PORTAL_CUSTOMER_IS_CLIENTS");
      // The old customer's name is not the new one's (nor a cleared customer's).
      if (patchHeader.CardName === undefined || patchHeader.CardCode === null) delete header.CardName;
    }
    if (lines) {
      // The quotation row is locked: no block is added or removed meanwhile (addBlock and removeBlock lock it).
      const have = new Set((await tx.select({ id: configuration.id }).from(configuration)
        .where(eq(configuration.quotationId, id))).map((b) => b.id));
      const named = lines.flatMap((l) => (l.kind === "block" ? [l.configId] : []));
      if (named.length !== have.size || new Set(named).size !== named.length || named.some((c) => !have.has(c)))
        throw bad("DRAFT_BLOCKS");
      if (external) {
        // A customer names no item code: it posts as U_CF_ItemCode, and the order copy makes or uses that item. A code
        // staff wrote rides along untouched (the form sends its lines back whole); any other is dropped.
        const staffCodes = new Set(row.draft.lines.flatMap((l) => (l.kind === "new" && l.code ? [l.code] : [])));
        lines = lines.map((l) => {
          if (l.kind !== "new" || l.code === undefined || staffCodes.has(l.code)) return l;
          const { code: _code, ...rest } = l;
          return rest;
        });
      }
    }
    const [u] = await tx.update(quotation)
      .set({ draft: { header, lines: lines ?? row.draft.lines }, ...listFieldsOf(header), updatedAt: dbNow })
      .where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { updatedAt: u!.updatedAt };
  });
}

/** The draft's lines with `f` applied, or null when there is no draft (a posted quotation reopened: its
 *  blocks' lines are SAP's, rewritten by the update). */
const withLines = (draft: QuotationDraft | null, f: (lines: DraftLine[]) => DraftLine[]) =>
  draft && { ...draft, lines: f(draft.lines) };

/**
 * A configured block of a model, at its model's batch quantities: the configuration row and its line at the
 * end of the draft, in one transaction. A customer picks among the published models only. Answers the
 * quotation's new `updated_at` with it, as every block write here does: the form's next `expectUpdatedAt`.
 */
export async function addBlock(tenantId: string, id: string, actor: Actor, o: {
  modelId: string; name: string; batches?: number[];
}): Promise<{ configId: string; updatedAt: Date }> {
  const w = await assertWritable(tenantId, id, actor);
  const model = await loadModel(tenantId, o.modelId);
  if (actor.side === "external" && !model.portal) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    const [c] = await tx.insert(configuration).values(blockRow(tenantId, id, actor, model, o)).returning({ id: configuration.id });
    const line: DraftLine = { kind: "block", configId: c!.id };
    const [u] = await tx.update(quotation).set({ draft: withLines(row.draft, (l) => [...l, line]), updatedAt: dbNow })
      .where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { configId: c!.id, updatedAt: u!.updatedAt };
  });
}

/** A block removed: its configuration deleted, its line with it. Answers the quotation's new `updated_at`, the
 *  form's next `expectUpdatedAt`.
 *  On a reopened posted quotation (no draft) its lines stay in SAP, still tagged with its id, until the update
 *  (post.ts updateQuotation) drops them: a tag naming a block the quotation carried at its last quote. */
export async function removeBlock(tenantId: string, id: string, actor: Actor, configId: string): Promise<{ updatedAt: Date }> {
  const w = await assertWritable(tenantId, id, actor);
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    const gone = await tx.delete(configuration)
      .where(and(eq(configuration.id, configId), eq(configuration.quotationId, id), eq(configuration.tenantId, tenantId)))
      .returning({ id: configuration.id });
    if (!gone.length) throw new ORPCError("NOT_FOUND");
    const [u] = await tx.update(quotation).set({
      draft: withLines(row.draft, (l) => l.filter((x) => !(x.kind === "block" && x.configId === configId))), updatedAt: dbNow,
    }).where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { updatedAt: u!.updatedAt };
  });
}

/** What a copied block takes from its source: the inputs and the calculation they produced — same inputs,
 *  same candidates, so the copy opens priced, and as stale as its source — never its frozen quoted figures. */
type ConfigurationRow = typeof configuration.$inferSelect;
const copyOf = (c: ConfigurationRow, o: { id?: string; quotationId: string; name: string; createdBy: string }) => ({
  ...o, tenantId: c.tenantId, modelId: c.modelId, entries: c.entries, batches: c.batches, margin: c.margin, tables: c.tables,
  sources: c.sources, candidates: c.candidates, selection: c.selection, calculatedAt: c.calculatedAt,
});

/** A copy of a block within its quotation, its line right after the source's, and the new `updated_at`. */
export async function duplicateBlock(tenantId: string, id: string, actor: Actor, configId: string): Promise<{ configId: string; updatedAt: Date }> {
  const w = await assertWritable(tenantId, id, actor);
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    const blocks = await tx.select().from(configuration).where(eq(configuration.quotationId, id));
    const src = blocks.find((b) => b.id === configId);
    if (!src) throw new ORPCError("NOT_FOUND");
    const [c] = await tx.insert(configuration).values(copyOf(src, {
      quotationId: id, name: copyName(src.name.trim() || "Configuration", blocks.map((b) => b.name)), createdBy: actor.userId,
    })).returning({ id: configuration.id });
    const line: DraftLine = { kind: "block", configId: c!.id };
    const [u] = await tx.update(quotation).set({
      draft: withLines(row.draft, (l) => {
        const at = l.findIndex((x) => x.kind === "block" && x.configId === configId);
        return at < 0 ? [...l, line] : [...l.slice(0, at + 1), line, ...l.slice(at + 1)];
      }),
      updatedAt: dbNow,
    }).where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { configId: c!.id, updatedAt: u!.updatedAt };
  });
}

/**
 * A draft deleted, with its blocks, events and files (cascade). Never a quotation in SAP — it is cancelled or
 * closed there. Staff delete their drafts; a customer its private one; a client's submitted quotation is
 * declined by staff, never deleted: it is the client's record too.
 */
export async function deleteDraft(tenantId: string, id: string, actor: Actor): Promise<void> {
  const w = await assertWritable(tenantId, id, actor);
  if (w.posted) throw bad("QUOTATION_POSTED_DELETE");
  if (actor.side === "internal" && w.fromPortal) throw bad("PORTAL_DELETE_DECLINE");
  const gone = await db.delete(quotation)
    .where(and(eq(quotation.id, id), eq(quotation.tenantId, tenantId), stillWritable(w), isNull(quotation.b1DocEntry)))
    .returning({ id: quotation.id });
  if (!gone.length) throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
}

const HEADER_KEYS = QuotationHeaderZ.keyof().options;

/** A SAP quotation's header as the draft's schema takes it, field by field (a date's day: B1 may send a time); one
 *  it does not (SAP's -1 "no sales employee") is left out, never stored unchecked. */
export const sapHeader = (doc: Record<string, unknown>): QuotationHeader => Object.fromEntries(HEADER_KEYS.flatMap((k) => {
  const v = doc[k] ?? undefined;
  const r = QuotationHeaderZ.shape[k].safeParse((k === "DocDate" || k === "DocDueDate") && typeof v === "string" ? v.slice(0, 10) : v);
  return r.success && r.data !== undefined && !(k === "SalesPersonCode" && (r.data as number) < 0) ? [[k, r.data]] : [];
}));

/** A posted quotation as a draft: SAP's header fields and plain lines, one read, each block's line where its
 *  first SAP line was (`blockIds`: source block → copy). A block whose lines SAP lacks (added after a reopen)
 *  goes last. ponytail: a SAP line the draft cannot hold (a text line, a description over 100) is left out;
 *  keep it once drafts carry text lines. */
async function draftOfPosted(tenantId: string, docEntry: number, company: string | null, blockIds: Map<string, string>) {
  const conn = await tenantConnector(tenantId);
  if (conn.companyDb !== company) throw new ORPCError("CONFLICT", { message: t("QUOTATION_OTHER_COMPANY", company ?? "?") });
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry))).data as Record<string, unknown>;
  const header = sapHeader(doc);
  const lines: DraftLine[] = [];
  const placed = new Set<string>();
  for (const l of (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? []) {
    const copy = blockIds.get(String(l[CONFIG_UDF] ?? ""));
    if (copy) {
      if (!placed.has(copy)) lines.push({ kind: "block", configId: copy });
      placed.add(copy);
      continue;
    }
    const r = DraftLineZ.safeParse({
      kind: "item", ItemCode: l.ItemCode, ItemDescription: l.ItemDescription ?? "", Quantity: l.Quantity,
      ...(typeof l.UnitPrice === "number" ? { UnitPrice: l.UnitPrice } : {}),
    });
    if (r.success) lines.push(r.data);
  }
  for (const copy of blockIds.values()) if (!placed.has(copy)) lines.push({ kind: "block", configId: copy });
  return { header, lines };
}

/**
 * A new staff draft like this quotation: its header, newly dated, and its lines, each block a copy of the
 * source's — or, `blocks: false` (no Configurator), its plain lines only. A draft is copied as stored; a posted
 * quotation from SAP's own header and lines (one read).
 */
export async function duplicateQuotation(tenantId: string, id: string, actor: Actor, o: { blocks: boolean }): Promise<{ id: string }> {
  if (actor.side !== "internal") throw new ORPCError("FORBIDDEN");
  const [src] = await db.select().from(quotation)
    .where(and(eq(quotation.id, id), eq(quotation.tenantId, tenantId), staffVisible)).limit(1);
  if (!src) throw new ORPCError("NOT_FOUND");
  const blocks = await db.select().from(configuration).where(eq(configuration.quotationId, id));
  const ids = new Map(blocks.map((b) => [b.id, crypto.randomUUID()]));
  const draft: QuotationDraft = src.draft
    ? { header: src.draft.header, lines: src.draft.lines.map((l) => (l.kind === "block" ? { ...l, configId: ids.get(l.configId)! } : l)) }
    : await draftOfPosted(tenantId, src.b1DocEntry!, src.b1Company, ids);
  const lines = o.blocks ? draft.lines : draft.lines.filter((l) => l.kind !== "block");
  return db.transaction(async (tx) => {
    const r = await createQuotation(tenantId, actor, { draft: { lines, header: { ...draft.header, ...freshDates() } } }, undefined, tx);
    if (o.blocks && blocks.length) await tx.insert(configuration).values(blocks.map((b) => copyOf(b, {
      id: ids.get(b.id)!, quotationId: r.id, name: b.name, createdBy: actor.userId,
    })));
    return r;
  });
}
