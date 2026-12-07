import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  canWrite, configModel, configuration, db, DocLineZ, quotation, QuotationHeaderZ, type DocLine, type QuotationHeader,
} from "@confire/db";
import { engineBatches, engineRows, pickOf, priceLines, regularOf } from "@confire/db/draft-lines";
import { B1Error, rowsOf, type B1Transport } from "@confire/b1";
import { DEDUP_UDF, pricedOf, type ConfigurationRow } from "../configurator/config-quote.ts";
import { calculateProject, linesOf } from "../configurator/config-project.ts";
import { adoptPosted, assertWritable, enterFixed, inputsOf, listFieldsOf } from "../lifecycle/lifecycle.ts";
import { postWrite, prepareWrite, type WriteCtx } from "../entities/entity-write.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { tenantConnector, tenantCurrency, viaB1 } from "../sap/b1.ts";
import { linkQuotation } from "../crm/deals.ts";
import { afterPost, type MailAnswer } from "../documents/document-mail.ts";
import { t, type TextKey } from "../platform/i18n/index.ts";

// SAP's create form's Save (spec 2026-12-07-configure-lines-design.md §5.6): the ONLY writer of the SAP quotations
// Confire posts, through entity-write.ts (the SAP access check, the profile's fields). The form's lines are posted
// as SAP DocumentLines, every configured line re-priced here from its configuration as stored (`priceLines`: the
// server is the one source of every figure), with the U_CF_Key check-then-create; then the quotation's Confire side
// enters `quoted` — a portal draft's own row, else a new side — and its configurations are linked to it, their
// figures frozen, in one transaction. From then on the quotation is SAP's (entities.update).

type Line = Record<string, unknown>;
const bad = (key: TextKey, ...args: (string | number)[]) => new ORPCError("BAD_REQUEST", { message: t(key, ...args) });

export const PostZ = z.object({
  commandId: z.string().min(1).max(64).describe("The create form's key: a retry with it never makes a second SAP document"),
  header: QuotationHeaderZ.describe("The header, with SAP's field names; CardCode required"),
  lines: z.array(DocLineZ).min(1).max(500).describe("The lines, with SAP's DocumentLine fields; a configured line is tagged U_CF_Config"),
  quotationId: z.uuid().optional().describe("The portal customer's draft this posts"),
  dealId: z.uuid().optional().describe("The CRM deal to link the quotation to"),
  notify: z.boolean().optional().describe("Send it to the customer from the workspace's mailbox"),
});
export type PostInput = z.infer<typeof PostZ>;

/** What SAP derives on a line: never sent on a create. */
const DERIVED = new Set(["LineNum", "LineTotal", "VisualOrder", "LineStatus", "RemainingOpenQuantity", "Price", "GrossTotal", "OpenAmount", "DocEntry"]);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A line as SAP takes it: SAP's derived fields and empty values out. */
const sapLine = (l: DocLine): Line =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => !DERIVED.has(k) && v !== undefined && v !== null && v !== ""));

// --- the configurations ----------------------------------------------------------------------------------

/** Every model's quote item of the tenant, upper case: a line on one is a configured line. */
async function quoteItems(tenantId: string): Promise<Map<string, string>> {
  const rows = await db.select({ id: configModel.id, code: sql<string | null>`${configModel.definition}->'pricing'->>'quoteItemCode'` })
    .from(configModel).where(eq(configModel.tenantId, tenantId));
  return new Map(rows.flatMap((r) => (r.code ? [[r.code.trim().toUpperCase(), r.id] as const] : [])));
}

/**
 * The configurations the lines name, checked and brought up to date, in order of first appearance: each this
 * tenant's, of no quotation yet (or of `quotationId`, the portal draft this posts), its lines the copy it holds (the
 * form sends them first, configs.calculate), calculated, and with a design picked when it has several. A line on a
 * quote item must be in one, and a configured line on its model's item. Every refusal names the line or the
 * configuration.
 */
async function checkedConfigs(tenantId: string, lines: DocLine[], quotationId: string | null): Promise<ConfigurationRow[]> {
  const items = await quoteItems(tenantId);
  const ids = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  const rows = ids.length ? await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId), inArray(configuration.id, ids))) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  lines.forEach((l, i) => {
    const model = items.get(l.ItemCode.trim().toUpperCase());
    if (!l.U_CF_Config) {
      if (model) throw bad("QUOTE_ITEM_NOT_CONFIGURED", i + 1, l.ItemCode);
      return;
    }
    const c = byId.get(l.U_CF_Config);
    if (!c || c.quotationId !== quotationId) throw bad("QUOTE_CONFIG_FOREIGN", i + 1);
    if (model !== c.modelId) throw bad("CONFIGURE_NOT_CONFIGURABLE", i + 1, l.ItemCode);
  });
  const out: ConfigurationRow[] = [];
  for (const id of ids) {
    const at = lines.findIndex((l) => l.U_CF_Config === id) + 1;
    // A stale calculation (a price sync, a model edit) is brought up to date first, as a read would.
    const calc = await calculateProject(tenantId, id);
    const [c] = await db.select().from(configuration).where(eq(configuration.id, id));
    if (!c || c.quotationId !== quotationId) throw bad("QUOTE_CONFIG_FOREIGN", at);
    if (JSON.stringify(linesOf(c.tables)) !== JSON.stringify(engineRows(regularOf(lines, id)))) throw bad("QUOTE_CONFIG_STALE", at);
    if (calc.state !== "current") throw bad("QUOTE_NEEDS_CALCULATION", at);
    if (pickOf(pricedOf(c)) === null) throw bad("QUOTE_NEEDS_SELECTION", at);
    out.push(c);
  }
  return out;
}

/** What a configuration adds to the quotation as posted: its regular lines' total, and the picked design's cost
 *  at the regular quantity. */
function quotedFigures(c: ConfigurationRow, posted: DocLine[]) {
  const pick = pickOf(pricedOf(c))!;
  const batch = engineBatches(linesOf(c.tables), c.batches)[0]!;
  const cost = (c.candidates[pick]?.perBatch.find((b) => b.batchQty === batch)?.outputs.unitCost ?? 0) * batch;
  const value = regularOf(posted, c.id).reduce((a, l) => a + round2((l.UnitPrice ?? 0) * l.Quantity), 0);
  return { pick, value, cost };
}

/** The lines as posting would price them now, from each configuration they name as stored (this tenant's, of no
 *  quotation or of `quotationId`): what a post proposal shows the user before they confirm it. Posting checks
 *  and prices them again. */
export async function previewLines(tenantId: string, lines: DocLine[], quotationId: string | null = null): Promise<DocLine[]> {
  const ids = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  if (!ids.length) return lines;
  const configs = await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId), inArray(configuration.id, ids),
    quotationId ? eq(configuration.quotationId, quotationId) : isNull(configuration.quotationId)));
  return configs.reduce((ls, c) => priceLines(ls, pricedOf(c, c.calculatedAt !== null && c.candidates.length > 0)), lines);
}

// --- SAP reads -------------------------------------------------------------------------------------------

/** What the side's list fields and the mail read off a quotation found by its key. */
const FOUND_SELECT = ["DocEntry", "DocNum", "CardCode", "CardName", "SalesPersonCode", "DocTotal", "DocCurrency"];

/** The quotation an earlier call wrote with `key`: we POSTed, B1 created it, the answer never arrived. */
async function foundByKey(b1: B1Transport, key: string): Promise<Line | undefined> {
  const filter = `${DEDUP_UDF} eq '${key.replace(/'/g, "''")}'`;
  const res = await viaB1(() => b1.readEntitySet("Quotations", { filter, select: FOUND_SELECT, top: 1 }).catch((e) => {
    // Only a 400 means "no such property"; an unreachable agent or a rejected session keeps its own status.
    if (e instanceof B1Error && e.status === 400) throw bad("QUOTE_CHECK_NO_UDF", DEDUP_UDF, e.message);
    throw e;
  }));
  return rowsOf(res.data)[0] as Line | undefined;
}

/** One find-then-create per U_CF_Key at a time, across processes: two posts of one form at once would both miss
 *  `foundByKey` and both create. The later one waits here, then finds the first's document and adopts it. A
 *  transaction-scoped advisory lock held over the SAP round trip: only posts of the same form wait on it. */
async function oneWriter<T>(key: string, run: () => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    return run();
  });
}

// --- post ------------------------------------------------------------------------------------------------

/**
 * Post the create form (§5.6): SAP access (Write on Quotations), a portal draft still staff's to post, the
 * configurations checked and every configured line re-priced, the U_CF_Key check-then-create, then the side at
 * `quoted` with its configurations linked. A retry with the same `commandId` adopts the document the first wrote.
 * `notify`: a quotation of staff's own goes to the customer from the workspace's mailbox; a portal customer's is
 * answered through the portal (the `quoted` event's notification).
 */
export async function postQuotation(tenantId: string, userId: string, input: PostInput):
  Promise<{ docEntry: number; docNum: number | null; id: string; mail: MailAnswer }> {
  const access = await staffAccessOf(tenantId, userId);
  if (!canWrite(access, "Quotations")) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", "Quotations") });
  const quotationId = input.quotationId ?? null;
  let draftHeader: QuotationHeader | undefined;
  if (quotationId) {
    const w = await assertWritable(tenantId, quotationId, { userId, side: "internal" });
    const [q] = await db.select({ draft: quotation.draft }).from(quotation).where(eq(quotation.id, quotationId));
    if (!w.fromPortal || !q?.draft) throw bad("DRAFT_POSTED");
    draftHeader = q.draft.header;
  }
  const { CardName: _name, ...header } = input.header;
  if (!header.CardCode) throw bad("QUOTE_NEEDS_CUSTOMER");
  if (draftHeader && header.CardCode !== draftHeader.CardCode) throw bad("PORTAL_CUSTOMER_IS_CLIENTS");
  const conn = await tenantConnector(tenantId);
  const ctx: WriteCtx = { tenantId, b1: conn.b1, companyDb: conn.companyDb, userId, access };

  const { doc, configs, lines, wrote } = await oneWriter(input.commandId, async () => {
    // A lost answer first (or a post of the same form that won the lock): SAP has the quotation.
    const prior = await foundByKey(ctx.b1, input.commandId);
    if (prior) {
      // Its configurations, linked by the first call or not yet: those of the lines still free are linked now.
      const ids = [...new Set(input.lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
      const configs = ids.length ? await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId),
        inArray(configuration.id, ids), quotationId ? eq(configuration.quotationId, quotationId) : isNull(configuration.quotationId))) : [];
      return { doc: prior, configs, lines: input.lines, wrote: false };
    }
    const configs = await checkedConfigs(tenantId, input.lines, quotationId);
    const lines = configs.reduce((ls, c) => priceLines(ls, pricedOf(c)), input.lines);
    // Configured lines are priced in the company's local currency, so a quotation with one is in it unless the
    // header says otherwise; one of plain lines alone keeps SAP's default.
    const currency = header.DocCurrency ?? (configs.length ? await tenantCurrency(tenantId) : null);
    const body = { ...header, ...(currency ? { DocCurrency: currency } : {}), DocumentLines: lines.map(sapLine), [DEDUP_UDF]: input.commandId };
    const prepared = await prepareWrite(ctx, "profile", { op: "create", entity: "Quotations", data: body });
    return { doc: (await postWrite(ctx, prepared)).row, configs, lines, wrote: true };
  });

  const docEntry = Number(doc.DocEntry);
  if (!Number.isFinite(docEntry)) throw new ORPCError("BAD_GATEWAY", { message: t("QUOTE_NO_DOCENTRY") });
  const docNum = doc.DocNum === undefined || doc.DocNum === null ? null : Number(doc.DocNum);
  const figures = new Map(configs.map((c) => [c.id, wrote ? quotedFigures(c, lines) : null]));
  const value = typeof doc.DocTotal === "number" ? doc.DocTotal : [...figures.values()].reduce((a, f) => a + (f?.value ?? 0), 0);
  const inputs = Object.fromEntries(configs.map((c) => [c.id, inputsOf(c)]));
  // In the side's transaction: the configurations become its own, their figures frozen.
  const link = async (tx: Parameters<NonNullable<Parameters<typeof enterFixed>[6]>>[0], id: string) => {
    for (const c of configs) {
      const f = figures.get(c.id);
      await tx.update(configuration).set({
        quotationId: id,
        ...(f ? { selection: { candidateIdx: f.pick }, quotedValue: f.value.toFixed(4), quotedCost: f.cost.toFixed(4) } : {}),
      }).where(and(eq(configuration.id, c.id), or(isNull(configuration.quotationId), eq(configuration.quotationId, id))));
    }
  };
  let id: string;
  const set = { draft: null, b1DocEntry: docEntry, b1Company: ctx.companyDb, quotedAt: new Date(), ...listFieldsOf(doc) };
  if (quotationId) {
    await enterFixed(tenantId, quotationId, "quoted", { docEntry, docNum, value, company: ctx.companyDb, inputs }, userId, set, (tx) => link(tx, quotationId));
    id = quotationId;
  } else {
    // Every SAP answer names its company (b1.ts adoptCompany): none here is a broken agent, not a user's mistake.
    if (!ctx.companyDb) throw new Error("posted to SAP with no company known");
    id = await adoptPosted(tenantId, ctx.companyDb, docEntry, listFieldsOf(doc), userId, { quoted: { docNum, value, inputs }, also: link });
  }
  if (input.dealId) await linkQuotation(tenantId, input.dealId, id);
  const mail: MailAnswer = input.notify && !quotationId ? await afterPost({
    tenantId, userId, b1: ctx.b1, companyDb: ctx.companyDb, entity: "Quotations",
    doc: wrote ? doc : { DocEntry: docEntry }, // the dedup path read a few fields: afterPost reads it
    quotations: async () => [id],
  }) : null;
  return { docEntry, docNum, id, mail };
}

