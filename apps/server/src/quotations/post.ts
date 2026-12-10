import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  canWrite, configModel, configuration, db, DocLineZ, quotation, request, QuotationHeaderZ, type DocLine, type RequestRow,
} from "@confire/db";
import { ENGINE_EXCLUDED, engineBatches, engineRows, movedOn, pickOf, priceLines, regularOf, sameRows } from "@confire/db/draft-lines";
import { B1Error, rowsOf, type B1Transport } from "@confire/b1";
import { DEDUP_UDF, pricedOf, type ConfigurationRow } from "../configurator/config-quote.ts";
import { calculateProject, linesOf } from "../configurator/config-project.ts";
import { adoptPosted, fencedRequest, inputsOf, listFieldsOf } from "../lifecycle/lifecycle.ts";
import { refreshListFields, sideFor } from "../lifecycle/walk.ts";
import { DERIVED_LINE, postWrite, prepareWrite, type WriteCtx } from "../entities/entity-write.ts";
import { staffAccessOf } from "../access/sap-access.ts";
import { tenantConnector, tenantCurrency, viaB1 } from "../sap/b1.ts";
import { linkQuotation } from "../crm/deals.ts";
import { afterPost, type MailAnswer } from "../documents/document-mail.ts";
import { t, type TextKey } from "../platform/i18n/index.ts";

// SAP's create form's Save (spec 2026-12-07-configure-lines-design.md §5.6): the ONLY writer of the SAP quotations
// Confire posts, through entity-write.ts (the SAP access check, the profile's fields). The form's lines are posted
// as SAP DocumentLines, every configured line re-priced here from its configuration as stored (`priceLines`: the
// server is the one source of every figure), with the U_CF_Key check-then-create; then the quotation's Confire side
// is made at `quoted` — taking over a customer's request, its events, files and configurations (lifecycle.ts
// adoptPosted) — and its configurations are linked to it, their figures frozen, in one transaction. A posted
// quotation's edit is saved here too (`updateQuotation`, spec 2026-12-08-document-lines-edit-design.md §6.4).

type Line = Record<string, unknown>;
const bad = (key: TextKey, ...args: (string | number)[]) => new ORPCError("BAD_REQUEST", { message: t(key, ...args) });

export const PostZ = z.object({
  commandId: z.string().min(1).max(64).describe("The create form's key: a retry with it never makes a second SAP document"),
  header: QuotationHeaderZ.describe("The header, with SAP's field names; CardCode required"),
  lines: z.array(DocLineZ).min(1).max(500).describe("The lines, with SAP's DocumentLine fields; a configured line is tagged U_CF_Config"),
  requestId: z.uuid().optional().describe("The portal customer's request this posts (requests.get)"),
  dealId: z.uuid().optional().describe("The CRM deal to link the quotation to"),
  notify: z.boolean().optional().describe("Send it to the customer from the workspace's mailbox"),
});
export type PostInput = z.infer<typeof PostZ>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A line as SAP takes it: SAP's derived fields and empty values out. */
const sapLine = (l: DocLine): Line =>
  Object.fromEntries(Object.entries(l).filter(([k, v]) => !DERIVED_LINE.has(k) && v !== undefined && v !== null && v !== ""));

// --- the configurations ----------------------------------------------------------------------------------

/** Every model's quote item of the tenant, upper case: a line on one is a configured line. */
async function quoteItems(tenantId: string): Promise<Map<string, string>> {
  const rows = await db.select({ id: configModel.id, code: sql<string | null>`${configModel.definition}->'pricing'->>'quoteItemCode'` })
    .from(configModel).where(eq(configModel.tenantId, tenantId));
  return new Map(rows.flatMap((r) => (r.code ? [[r.code.trim().toUpperCase(), r.id] as const] : [])));
}

/** A configuration the form may post: no quotation yet, and the request this posts (`requestId`) or a staff draft
 *  (configured while posting it, or a staff quotation's) — never a customer's draft (`cardCode`). */
const postable = (requestId: string | null) => and(isNull(configuration.quotationId), isNull(configuration.cardCode),
  or(isNull(configuration.requestId), requestId ? eq(configuration.requestId, requestId) : undefined))!;
const isPostable = (c: Pick<ConfigurationRow, "quotationId" | "requestId" | "cardCode">, requestId: string | null) =>
  c.quotationId === null && c.cardCode === null && (c.requestId === null || c.requestId === requestId);

/** Which configurations a write may name: the post's are postable with its request; an update's (`updateQuotation`)
 *  are this quotation's or staff drafts made during its edit. */
type Mine = (c: Pick<ConfigurationRow, "quotationId" | "requestId" | "cardCode">) => boolean;

/**
 * The configurations the lines name, checked and brought up to date, in order of first appearance: each this
 * tenant's, `mine` (postable: of no quotation yet, and of the request this posts, or of none), its lines the
 * copy it holds (the form sends them first, configs.calculate), calculated, and with a design picked when it has
 * several. A line on a quote item must be in one, and a configured line on its model's item. Every refusal names
 * the line or the configuration. An update checks only what it changes: `ids`, the configurations, and `lineAt`,
 * the lines.
 */
async function checkedConfigs(tenantId: string, lines: DocLine[], mine: Mine,
  o: { ids?: ReadonlySet<string>; lineAt?: (i: number) => boolean } = {}): Promise<ConfigurationRow[]> {
  const items = await quoteItems(tenantId);
  const ids = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  const rows = ids.length ? await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId), inArray(configuration.id, ids))) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  lines.forEach((l, i) => {
    if (o.lineAt && !o.lineAt(i)) return;
    const model = items.get(l.ItemCode.trim().toUpperCase());
    if (!l.U_CF_Config) {
      if (model) throw bad("QUOTE_ITEM_NOT_CONFIGURED", i + 1, l.ItemCode);
      return;
    }
    const c = byId.get(l.U_CF_Config);
    if (!c || !mine(c)) throw bad("QUOTE_CONFIG_FOREIGN", i + 1);
    if (model !== c.modelId) throw bad("CONFIGURE_NOT_CONFIGURABLE", i + 1, l.ItemCode);
  });
  const out: ConfigurationRow[] = [];
  for (const id of ids) {
    if (o.ids && !o.ids.has(id)) continue;
    const at = lines.findIndex((l) => l.U_CF_Config === id) + 1;
    // A stale calculation (a price sync, a model edit) is brought up to date first, as a read would.
    const calc = await calculateProject(tenantId, id);
    const [c] = await db.select().from(configuration).where(eq(configuration.id, id));
    if (!c || !mine(c)) throw bad("QUOTE_CONFIG_FOREIGN", at);
    if (!sameRows(linesOf(c.tables), engineRows(regularOf(lines, id)))) throw bad("QUOTE_CONFIG_STALE", at);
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

/** The lines as posting would price them now, from each configuration they name as stored (this tenant's,
 *  postable with `requestId`): what a post proposal shows the user before they confirm it. Posting checks and
 *  prices them again. */
export async function previewLines(tenantId: string, lines: DocLine[], requestId: string | null = null): Promise<DocLine[]> {
  const ids = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  if (!ids.length) return lines;
  const configs = await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId), inArray(configuration.id, ids),
    postable(requestId)));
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
 * Post the create form (§5.6): SAP access (Write on Quotations), a request still sent, the configurations checked
 * and every configured line re-priced, the U_CF_Key check-then-create, then the side at `quoted` with its
 * configurations linked. A retry with the same `commandId` adopts the document the first wrote. `notify`: a
 * quotation of staff's own goes to the customer from the workspace's mailbox; a portal customer's is answered
 * through the portal (the `quoted` event's notification).
 */
export async function postQuotation(tenantId: string, userId: string, input: PostInput):
  Promise<{ docEntry: number; docNum: number | null; id: string; mail: MailAnswer }> {
  const access = await staffAccessOf(tenantId, userId);
  if (!canWrite(access, "Quotations")) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", "Quotations") });
  const requestId = input.requestId ?? null;
  let req: RequestRow | undefined;
  if (requestId) {
    [req] = await db.select().from(request).where(and(eq(request.id, requestId), eq(request.tenantId, tenantId))).limit(1);
    if (fencedRequest(req, { userId, side: "internal" }).status !== "submitted") throw new ORPCError("CONFLICT", { message: t("REQUEST_POSTED") });
  }
  const { CardName: _name, ...header } = input.header;
  if (!header.CardCode) throw bad("QUOTE_NEEDS_CUSTOMER");
  if (req && header.CardCode !== req.cardCode) throw bad("PORTAL_CUSTOMER_IS_CLIENTS");
  const conn = await tenantConnector(tenantId);
  const ctx: WriteCtx = { tenantId, b1: conn.b1, companyDb: conn.companyDb, userId, access };

  const { doc, configs, lines, wrote } = await oneWriter(input.commandId, async () => {
    // A lost answer first (or a post of the same form that won the lock): SAP has the quotation.
    const prior = await foundByKey(ctx.b1, input.commandId);
    if (prior) {
      // Its configurations, linked by the first call or not yet: those of the lines still free are linked now.
      const ids = [...new Set(input.lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
      const configs = ids.length ? await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId),
        inArray(configuration.id, ids), postable(requestId))) : [];
      return { doc: prior, configs, lines: input.lines, wrote: false };
    }
    const configs = await checkedConfigs(tenantId, input.lines, (c) => isPostable(c, requestId));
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
  // In the side's transaction, after a request's configurations moved to it: they become its own, their figures frozen.
  const link = async (tx: Parameters<NonNullable<NonNullable<Parameters<typeof adoptPosted>[5]>["also"]>>[0], id: string) => {
    for (const c of configs) {
      const f = figures.get(c.id);
      await tx.update(configuration).set({
        quotationId: id,
        ...(f ? { selection: { candidateIdx: f.pick }, quotedValue: f.value.toFixed(4), quotedCost: f.cost.toFixed(4) } : {}),
      }).where(and(eq(configuration.id, c.id), or(isNull(configuration.quotationId), eq(configuration.quotationId, id))));
    }
  };
  // Every SAP answer names its company (b1.ts adoptCompany): none here is a broken agent, not a user's mistake.
  if (!ctx.companyDb) throw new Error("posted to SAP with no company known");
  const id = await adoptPosted(tenantId, ctx.companyDb, docEntry, listFieldsOf(doc), userId,
    { quoted: { docNum, value, inputs }, ...(requestId ? { requestId } : {}), also: link });
  if (input.dealId) await linkQuotation(tenantId, input.dealId, id);
  const mail: MailAnswer = input.notify && !requestId ? await afterPost({
    tenantId, userId, b1: ctx.b1, companyDb: ctx.companyDb, entity: "Quotations",
    doc: wrote ? doc : { DocEntry: docEntry }, // the dedup path read a few fields: afterPost reads it
    quotations: async () => [id],
  }) : null;
  return { docEntry, docNum, id, mail };
}


// --- update ----------------------------------------------------------------------------------------------

export const UpdateZ = z.object({
  docEntry: z.number().int().positive(),
  etag: z.string().min(1).describe("The ETag read with the quotation: a change since is CONFLICT"),
  header: z.record(z.string(), z.unknown()).describe("The header fields changed, SAP's names"),
  lines: z.array(DocLineZ.extend({ LineNum: z.number().int().nonnegative().optional() })).max(500)
    .describe("Every line the quotation keeps, as the form holds it: one with a LineNum is SAP's, one without is new; a line left out is deleted"),
});
export type UpdateInput = z.infer<typeof UpdateZ>;

/**
 * Save a posted quotation's edit (§6.4): Write on Quotations, the lines as one replace PATCH under the ETag
 * (entity-write.ts `replaceLines`: a moved-on line is never changed or dropped). The configurations whose lines it
 * changes are checked as a post checks them — this quotation's, or made by Configure during the edit — but not
 * re-priced: the form put their prices on as they changed and a typed one stays; one with a moved-on line is frozen.
 * Then the side (made now for a SAP-made quotation) gets the new configurations, every configuration on the lines its
 * figures frozen again from the lines as saved, and its list fields off the re-read document.
 */
export async function updateQuotation(tenantId: string, userId: string, input: UpdateInput): Promise<{ row: Line; etag: string | null }> {
  const access = await staffAccessOf(tenantId, userId);
  if (!canWrite(access, "Quotations")) throw new ORPCError("FORBIDDEN", { message: t("ENTITY_FORBIDDEN", "Quotations") });
  const conn = await tenantConnector(tenantId);
  const ctx: WriteCtx = { tenantId, b1: conn.b1, companyDb: conn.companyDb, userId, access };
  const p = await prepareWrite(ctx, "profile", {
    op: "update", entity: "Quotations", key: input.docEntry, etag: input.etag, data: { ...input.header, DocumentLines: input.lines },
  }, { readBefore: true });
  if (p.op !== "update" || !p.before) throw new Error("an update prepared without its document");

  // What the edit changes, per configuration: a new line, a line deleted, an engine field. A price is not one.
  const before = (p.before.DocumentLines as Line[] | undefined) ?? [];
  const sent = p.payload.DocumentLines as Line[];
  const changedAt = new Set(sent.flatMap((l, i) => (l.LineNum === undefined || Object.keys(l).some((k) => !ENGINE_EXCLUDED.has(k)) ? [i] : [])));
  const kept = new Set(input.lines.map((l) => l.LineNum));
  const frozen = new Set(before.filter(movedOn).flatMap((l) => (typeof l.U_CF_Config === "string" ? [l.U_CF_Config] : [])));
  const changed = new Set([
    ...input.lines.flatMap((l, i) => (changedAt.has(i) && l.U_CF_Config ? [l.U_CF_Config] : [])),
    ...before.flatMap((l) => (!kept.has(l.LineNum as number) && typeof l.U_CF_Config === "string" ? [l.U_CF_Config] : [])),
  ].filter((id) => !frozen.has(id)));
  const [had] = ctx.companyDb ? await db.select({ id: quotation.id }).from(quotation).where(and(
    eq(quotation.tenantId, tenantId), eq(quotation.b1Company, ctx.companyDb), eq(quotation.b1DocEntry, input.docEntry),
  )).limit(1) : [];
  const mine: Mine = (c) => (c.quotationId === null && c.requestId === null && c.cardCode === null) || (!!had && c.quotationId === had.id);
  // Only the lines that are new or changed, and the configurations whose lines are: a SAP user's line untouched
  // here is not judged.
  await checkedConfigs(tenantId, input.lines, mine, { ids: changed, lineAt: (i) => changedAt.has(i) });

  const saved = await postWrite(ctx, p);
  const id = await sideFor(tenantId, input.docEntry, userId);
  const lines = ((saved.row.DocumentLines as DocLine[] | undefined) ?? []);
  const ids = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  const configs = ids.length ? await db.select().from(configuration).where(and(eq(configuration.tenantId, tenantId), inArray(configuration.id, ids))) : [];
  for (const c of configs) {
    if (!mine(c) && c.quotationId !== id) continue;
    const f = pickOf(pricedOf(c)) === null ? null : quotedFigures(c, lines);
    await db.update(configuration).set({
      quotationId: id, ...(f ? { selection: { candidateIdx: f.pick }, quotedValue: f.value.toFixed(4), quotedCost: f.cost.toFixed(4) } : {}),
    }).where(and(eq(configuration.id, c.id), or(isNull(configuration.quotationId), eq(configuration.quotationId, id))));
  }
  // DocTotal moves with the lines.
  const [side] = await db.select({
    id: quotation.id, cardCode: quotation.cardCode, cardName: quotation.cardName, salesPersonCode: quotation.salesPersonCode,
    docNum: quotation.docNum, docTotal: quotation.docTotal, currency: quotation.currency,
  }).from(quotation).where(eq(quotation.id, id));
  if (side) await refreshListFields(side, listFieldsOf(saved.row));
  return { row: saved.row, etag: saved.etag };
}
