import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  db, configModel, configuration, portalCompany, quotation, DraftLineZ, PortalHeaderZ, QuotationHeaderZ,
  type DocLine, type DraftLine, type QuotationHeader,
} from "@confire/db";
import { engineBatches, engineRows, regularOf, seedExtras } from "@confire/db/draft-lines";
import { LINES, type LineRow, type ModelDef } from "@confire/config-engine";
import {
  assertWritable, createQuotation, dbNow, lockWritable, stillWritable, type Actor,
} from "../lifecycle/lifecycle.ts";
import { linesOf, loadModel } from "../configurator/config-project.ts";
import { CALC_PRICE_UDF, CONFIG_UDF, type ConfigurationRow } from "../configurator/config-quote.ts";
import { agentRequester, DirectTransport } from "@confire/b1";
import { agentTarget, tenantConnector, viaB1 } from "../sap/b1.ts";
import { t, type TextKey } from "../platform/i18n/index.ts";

// A portal customer's draft (spec 2026-12-07-configure-lines-design.md §5.2, §5.8): the one quotation stored
// unposted — a header and DocumentLines with SAP's field names, never a price — and its configurations' copies of
// their lines. The ONLY writer of `quotation.draft` and its list fields before posting, and of a portal draft's
// configurations' create, lines and delete; a configuration's other inputs are the configurator's procedures', the
// step lifecycle.ts'. Staff never store a draft: they quote in SAP's create form and post (post.ts); Duplicate is
// the form filled from a SAP quotation (`duplicateQuotation`).
//
// Every write checks `assertWritable`, locks the quotation where it found it (`lockWritable`), and stamps
// `updated_at` in the same statement as its own change.

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
/** A new quotation's dates: today, valid 30 days. ponytail: UTC days; the tenant's time zone if a quotation made
 *  past midnight in Spain dated yesterday ever matters. */
export const freshDates = () => ({ DocDate: isoDay(new Date()), DocDueDate: isoDay(new Date(Date.now() + 30 * 86_400_000)) });

export const bad = (key: TextKey, ...args: (string | number)[]) => new ORPCError("BAD_REQUEST", { message: t(key, ...args) });
export const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "header"}: ${i.message}`).join("; ");

/** How long creating a draft waits for its one optional SAP read: a hung agent must not hold up New quotation. */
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

const customerOnly = (actor: Actor) => {
  if (actor.side !== "external" || !actor.cardCode) throw new ORPCError("FORBIDDEN");
  return actor.cardCode;
};

/** A customer's new private draft: dated today, valid 30 days, its seat's company's (lifecycle.ts' createQuotation
 *  fences it), named as the portal knows the company, with the customer's default sales employee from SAP. */
export async function createDraft(tenantId: string, actor: Actor): Promise<{ id: string }> {
  const cardCode = customerOnly(actor);
  const [company] = await db.select({ cardName: portalCompany.cardName }).from(portalCompany)
    .where(and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, cardCode))).limit(1);
  const bp = await partnerOf(tenantId, cardCode);
  const header: QuotationHeader = { ...freshDates(), CardCode: cardCode, CardName: company?.cardName ?? bp.CardName, SalesPersonCode: bp.SalesPersonCode };
  return createQuotation(tenantId, actor, { draft: { header, lines: [] } });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DraftConfig = Pick<ConfigurationRow, "id" | "tables"> & { definition: ModelDef };

/** The draft's configurations, each with its model. */
const configsOf = (q: Tx | typeof db, quotationId: string): Promise<DraftConfig[]> =>
  q.select({ id: configuration.id, tables: configuration.tables, definition: configModel.definition }).from(configuration)
    .innerJoin(configModel, eq(configModel.id, configuration.modelId)).where(eq(configuration.quotationId, quotationId))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));

const sameItem = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * Each configuration's copy kept in step with the draft's lines, in the caller's transaction (inputs and candidates
 * move in one statement): one whose lines changed gets the new copy with its calculation emptied — its extras reset
 * to the model's when its line count crosses one — and one left without lines is deleted.
 */
async function syncConfigs(tx: Tx, configs: DraftConfig[], lines: DraftLine[]) {
  for (const c of configs) {
    const rows: LineRow[] = engineRows(regularOf(lines as DocLine[], c.id));
    const cur = linesOf(c.tables);
    if (!rows.length) { await tx.delete(configuration).where(eq(configuration.id, c.id)); continue; }
    if (JSON.stringify(rows) === JSON.stringify(cur)) continue;
    const crossed = (cur.length === 1) !== (rows.length === 1);
    await tx.update(configuration).set({
      tables: { ...c.tables, [LINES]: rows },
      ...(crossed ? { batches: seedExtras(c.definition.batchDefaults, engineBatches(rows, [])[0]!) } : {}),
      candidates: [], selection: null, calculatedAt: null, updatedAt: new Date(),
    }).where(eq(configuration.id, c.id));
  }
}

/** Why a customer's configured line is refused, or null: a tag must name one of this draft's configurations, on its
 *  model's quote item. */
function tagProblem(l: DraftLine, configs: Map<string, DraftConfig>): TextKey | null {
  if (!l.U_CF_Config) return null;
  const c = configs.get(l.U_CF_Config);
  if (!c) return "PATCH_NOT_EDITABLE";
  return sameItem(l.ItemCode, c.definition.pricing.quoteItemCode) ? null : "CONFIGURED_ITEM_CHANGED";
}

/**
 * A customer's edit of its draft: NumAtCard and Comments merged over the header (its CardCode is its company's,
 * locked), `lines` replacing the lines whole — DocumentLines with the portal's fields only (DraftLineZ is the
 * allowlist: no price), a configured line naming one of this draft's configurations on its model's quote item. The
 * configurations' copies follow in the same transaction. `expectUpdatedAt`: the quotation the caller read — any
 * write since is a CONFLICT, not lost under this one.
 */
export async function patchDraft(tenantId: string, id: string, actor: Actor, patch: {
  header?: unknown; lines?: unknown[]; expectUpdatedAt: Date;
}): Promise<{ updatedAt: Date }> {
  customerOnly(actor);
  // What is stored is what parsed, never the caller's object as given.
  let patchHeader: z.infer<typeof PortalHeaderZ> | undefined;
  let lines: DraftLine[] | undefined;
  if (patch.header) {
    const r = PortalHeaderZ.strict().safeParse(patch.header);
    if (!r.success) throw bad("PATCH_NOT_EDITABLE", issues(r.error));
    patchHeader = r.data;
  }
  if (patch.lines) {
    const r = z.array(DraftLineZ).max(500).safeParse(patch.lines);
    if (!r.success) throw bad("PATCH_NOT_EDITABLE", issues(r.error));
    lines = r.data;
  }
  const w = await assertWritable(tenantId, id, actor);
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    if (!row.draft) throw bad("DRAFT_POSTED");
    if (row.updatedAt.getTime() !== patch.expectUpdatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
    const header = { ...row.draft.header, ...patchHeader };
    if (lines) {
      const configs = await configsOf(tx, id);
      const byId = new Map(configs.map((c) => [c.id, c]));
      lines.forEach((l, i) => {
        const problem = tagProblem(l, byId);
        if (problem) throw bad(problem, `${i + 1}: ${CONFIG_UDF}`);
      });
      await syncConfigs(tx, configs, lines);
    }
    const [u] = await tx.update(quotation)
      .set({ draft: { header, lines: lines ?? row.draft.lines }, updatedAt: dbNow })
      .where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { updatedAt: u!.updatedAt };
  });
}

/**
 * Configure on a customer's draft (§5.3, §5.8): `lines` (positions in the draft) configured together — all on one
 * published model's quote item, in at most one configuration, which they join — or, with none, a new line of
 * `modelId`'s quote item (quantity 1) appended and configured alone. The lines are tagged and the configuration's
 * copy written in one transaction. Answers the configuration and the quotation's new `updated_at`.
 */
export async function configureDraft(tenantId: string, id: string, actor: Actor, o: {
  expectUpdatedAt: Date; lines?: number[]; modelId?: string;
}): Promise<{ configId: string; updatedAt: Date }> {
  customerOnly(actor);
  const w = await assertWritable(tenantId, id, actor);
  const published = await db.select({ id: configModel.id, definition: configModel.definition }).from(configModel)
    .where(and(eq(configModel.tenantId, tenantId), eq(configModel.portal, true)));
  return db.transaction(async (tx) => {
    const row = await lockWritable(tx, tenantId, id, w);
    if (!row.draft) throw bad("DRAFT_POSTED");
    if (row.updatedAt.getTime() !== o.expectUpdatedAt.getTime()) throw new ORPCError("CONFLICT", { message: t("DRAFT_STALE") });
    const lines = [...row.draft.lines];
    let picked = o.lines ?? [];
    let model: (typeof published)[number] | undefined;
    if (!picked.length) {
      model = published.find((m) => m.id === o.modelId);
      if (!model) throw new ORPCError("NOT_FOUND", { message: t("MODEL_NOT_FOUND") });
      lines.push({ ItemCode: model.definition.pricing.quoteItemCode, Quantity: 1 });
      picked = [lines.length - 1];
    } else {
      if (picked.some((p) => !lines[p])) throw bad("CONFIGURE_REFUSED");
      model = published.find((m) => picked.every((p) => sameItem(lines[p]!.ItemCode, m.definition.pricing.quoteItemCode)));
      if (!model) throw bad("CONFIGURE_REFUSED");
    }
    const tags = [...new Set(picked.flatMap((p) => (lines[p]!.U_CF_Config ? [lines[p]!.U_CF_Config!] : [])))];
    if (tags.length > 1) throw bad("CONFIGURE_REFUSED");
    let configId = tags[0];
    if (!configId) {
      const rows = engineRows(picked.map((p) => lines[p]!) as DocLine[]);
      const [c] = await tx.insert(configuration).values({
        tenantId, quotationId: id, modelId: model.id, name: model.definition.name, createdBy: actor.userId,
        tables: { [LINES]: rows }, batches: seedExtras(model.definition.batchDefaults, engineBatches(rows, [])[0]!),
      }).returning({ id: configuration.id });
      configId = c!.id;
    }
    for (const p of picked) lines[p] = { ...lines[p]!, U_CF_Config: configId };
    await syncConfigs(tx, await configsOf(tx, id), lines);
    const [u] = await tx.update(quotation).set({ draft: { ...row.draft, lines }, updatedAt: dbNow })
      .where(eq(quotation.id, id)).returning({ updatedAt: quotation.updatedAt });
    return { configId, updatedAt: u!.updatedAt };
  });
}

/**
 * A customer's private draft deleted, with its configurations, events and files (cascade). A client's submitted
 * quotation is declined by staff, never deleted: it is the client's record too.
 */
export async function deleteDraft(tenantId: string, id: string, actor: Actor): Promise<void> {
  customerOnly(actor);
  const w = await assertWritable(tenantId, id, actor);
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

/** The line fields a duplicate carries: what the create form's grid edits, and Confire's UDFs. A field SAP derives
 *  or that ties the line to its document (LineNum, base links, statuses) stays behind. */
const COPIED = new Set(["ItemCode", "ItemDescription", "Quantity", "UnitPrice", "DiscountPercent", "WarehouseCode", "TaxCode",
  "Width1", "Lengh1", "LineType", "FreeText", "ShipDate"]);

/**
 * The create form filled from a SAP quotation (Duplicate, §5.10): its header newly dated, and its lines, each
 * configuration of the quotation copied as a new one with no quotation and its lines tagged with the copy — or,
 * `configurator: false`, its configured lines left out. A line tagged with a configuration this quotation does not
 * hold (copied in the SAP client) loses the tag.
 */
export async function duplicateQuotation(tenantId: string, userId: string, docEntry: number, o: { configurator: boolean }):
  Promise<{ header: QuotationHeader; lines: DocLine[] }> {
  const conn = await tenantConnector(tenantId);
  const doc = (await viaB1(() => conn.b1.readEntity("Quotations", docEntry))).data as Record<string, unknown>;
  const [side] = conn.companyDb ? await db.select({ id: quotation.id }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), eq(quotation.b1Company, conn.companyDb), eq(quotation.b1DocEntry, docEntry))).limit(1) : [];
  const sapLines = (doc.DocumentLines as Record<string, unknown>[] | undefined) ?? [];
  const tagged = [...new Set(sapLines.flatMap((l) => (typeof l[CONFIG_UDF] === "string" && l[CONFIG_UDF] ? [l[CONFIG_UDF] as string] : [])))];
  const sources = side && tagged.length && o.configurator
    ? await db.select().from(configuration).where(and(eq(configuration.quotationId, side.id), inArray(configuration.id, tagged))) : [];
  const ids = new Map(sources.map((c) => [c.id, crypto.randomUUID()]));
  const lines = sapLines.flatMap((l): DocLine[] => {
    const tag = typeof l[CONFIG_UDF] === "string" ? (l[CONFIG_UDF] as string) : "";
    if (tag && !o.configurator) return [];
    const copy = Object.fromEntries(Object.entries(l).filter(([k, v]) =>
      (COPIED.has(k) || (k.startsWith("U_") && k !== CONFIG_UDF)) && v !== null && v !== "")) as DocLine;
    const id = ids.get(tag);
    return [id ? { ...copy, [CONFIG_UDF]: id } : (({ [CALC_PRICE_UDF]: _c, ...rest }) => rest as DocLine)(copy)];
  });
  if (sources.length) await db.insert(configuration).values(sources.map((c) => ({
    id: ids.get(c.id)!, tenantId, quotationId: null, modelId: c.modelId, name: c.name, entries: c.entries, batches: c.batches,
    margin: c.margin, tables: c.tables, sources: c.sources, candidates: c.candidates, selection: c.selection,
    calculatedAt: c.calculatedAt, createdBy: userId,
  })));
  return { header: { ...sapHeader(doc), ...freshDates() }, lines };
}
