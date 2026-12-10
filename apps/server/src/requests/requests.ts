import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  db, configModel, configuration, portalCompany, request, RequestLineZ, PortalHeaderZ,
  type DocLine, type QuotationHeader, type RequestLine,
} from "@confire/db";
import { engineBatches, engineRows, regularOf, sameRows, seedExtras } from "@confire/db/draft-lines";
import { LINES, type LineRow, type ModelDef } from "@confire/config-engine";
import { assertRequestWritable, createRequest as insertRequest, dbNow, lockRequest, type Actor } from "../lifecycle/lifecycle.ts";
import { linesOf } from "../configurator/config-project.ts";
import { CONFIG_UDF, type ConfigurationRow } from "../configurator/config-quote.ts";
import { agentRequester, DirectTransport } from "@confire/b1";
import { agentTarget } from "../sap/b1.ts";
import { freshDates } from "../quotations/duplicate.ts";
import { t, type TextKey } from "../platform/i18n/index.ts";

// A request: a portal customer's quotation before staff post it (spec 2026-12-08-requests-design.md;
// configure-lines spec §5.8) — a header and DocumentLines with SAP's field names, never a price — and its
// configurations' copies of their lines. The ONLY writer of a request's header, lines and list fields, of its
// deletion, and of its configurations' link, lines and delete: the customer's form configures on drafts
// (config-project.ts createDraft) and its Save links the ones its lines name. A configuration's other inputs are the
// configurator's procedures', the status lifecycle.ts'. Staff never store one: they quote in SAP's create form and
// post (quotations/post.ts), a request too.
//
// Every write checks `assertRequestWritable`, locks the request while it is still private (`lockRequest`), and
// stamps `updated_at` in the same statement as its own change.

/** A request is named by the customer's reference: none is saved or sent without one. */
export const hasReference = (h: { NumAtCard?: string | null }) => !!h.NumAtCard?.trim();

export const bad = (key: TextKey, ...args: (string | number)[]) => new ORPCError("BAD_REQUEST", { message: t(key, ...args) });
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "header"}: ${i.message}`).join("; ");

/** How long creating a request waits for its one optional SAP read: a hung agent must not hold up its first Save. */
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

/** A customer's new private request, stored by its first Save (the portal's create form): its reference, comments
 *  and lines, as `patchRequest` takes them, the drafts they name linked in the same transaction. The rest of the
 *  header is the server's: dated today, valid 30 days, its seat's company's (lifecycle.ts' createRequest fences it),
 *  named as the portal knows the company, with the customer's default sales employee from SAP. */
export async function createRequest(tenantId: string, actor: Actor, input: {
  header: z.infer<typeof PortalHeaderZ>; lines: RequestLine[];
}): Promise<{ id: string }> {
  const cardCode = customerOnly(actor);
  if (!hasReference(input.header)) throw bad("REQUEST_NO_REFERENCE");
  const [company] = await db.select({ cardName: portalCompany.cardName }).from(portalCompany)
    .where(and(eq(portalCompany.tenantId, tenantId), eq(portalCompany.cardCode, cardCode))).limit(1);
  const bp = await partnerOf(tenantId, cardCode);
  const header: QuotationHeader = {
    ...freshDates(), CardCode: cardCode, CardName: company?.cardName ?? bp.CardName, SalesPersonCode: bp.SalesPersonCode,
    NumAtCard: input.header.NumAtCard, ...(input.header.Comments ? { Comments: input.header.Comments } : {}),
  };
  return insertRequest(tenantId, actor, header, input.lines, (tx, id) => linkConfigs(tx, tenantId, id, actor, input.lines));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type RequestConfig = Pick<ConfigurationRow, "id" | "tables"> & { definition: ModelDef };

/** The request's configurations, each with its model. */
const configsOf = (q: Tx | typeof db, requestId: string): Promise<RequestConfig[]> =>
  q.select({ id: configuration.id, tables: configuration.tables, definition: configModel.definition }).from(configuration)
    .innerJoin(configModel, eq(configModel.id, configuration.modelId)).where(eq(configuration.requestId, requestId))
    .orderBy(asc(configuration.createdAt), asc(configuration.id));

const sameItem = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * Each configuration's copy kept in step with the request's lines, in the caller's transaction (inputs and candidates
 * move in one statement): one whose lines changed gets the new copy with its calculation emptied — its extras reset
 * to the model's when its line count crosses one — and one left without lines is deleted.
 */
async function syncConfigs(tx: Tx, configs: RequestConfig[], lines: RequestLine[]) {
  for (const c of configs) {
    const rows: LineRow[] = engineRows(regularOf(lines as DocLine[], c.id));
    const cur = linesOf(c.tables);
    if (!rows.length) { await tx.delete(configuration).where(eq(configuration.id, c.id)); continue; }
    if (sameRows(rows, cur)) continue;
    const crossed = (cur.length === 1) !== (rows.length === 1);
    await tx.update(configuration).set({
      tables: { ...c.tables, [LINES]: rows },
      ...(crossed ? { batches: seedExtras(c.definition.batchDefaults, engineBatches(rows, [])[0]!) } : {}),
      candidates: [], selection: null, calculatedAt: null, updatedAt: new Date(),
    }).where(eq(configuration.id, c.id));
  }
}

/**
 * The configurations `lines` name, checked and kept in step, in the caller's transaction: the customer's own drafts
 * (its company's, made by this seat) become the request's, then every tag must name one of the request's
 * configurations on its model's quote item, and their copies follow the lines (syncConfigs).
 */
async function linkConfigs(tx: Tx, tenantId: string, requestId: string, actor: Actor, lines: RequestLine[]) {
  const tags = [...new Set(lines.flatMap((l) => (l.U_CF_Config ? [l.U_CF_Config] : [])))];
  if (tags.length) {
    await tx.update(configuration).set({ requestId, cardCode: null }).where(and(
      eq(configuration.tenantId, tenantId), inArray(configuration.id, tags), isNull(configuration.requestId),
      isNull(configuration.quotationId), eq(configuration.cardCode, actor.cardCode!), eq(configuration.createdBy, actor.userId)));
  }
  const configs = await configsOf(tx, requestId);
  const byId = new Map(configs.map((c) => [c.id, c]));
  lines.forEach((l, i) => {
    const problem = tagProblem(l, byId);
    if (problem) throw bad(problem, `${i + 1}: ${CONFIG_UDF}`);
  });
  await syncConfigs(tx, configs, lines);
}

/** Why a customer's configured line is refused, or null: a tag must name one of this request's configurations, on
 *  its model's quote item. */
function tagProblem(l: RequestLine, configs: Map<string, RequestConfig>): TextKey | null {
  if (!l.U_CF_Config) return null;
  const c = configs.get(l.U_CF_Config);
  if (!c) return "PATCH_NOT_EDITABLE";
  return sameItem(l.ItemCode, c.definition.pricing.quoteItemCode) ? null : "CONFIGURED_ITEM_CHANGED";
}

/**
 * A customer's edit of its request: NumAtCard and Comments merged over the header (its CardCode is its company's,
 * locked), `lines` replacing the lines whole — DocumentLines with the portal's fields only (RequestLineZ is the
 * allowlist: no price), a configured line naming one of this request's configurations, or one of the seat's drafts,
 * on its model's quote item. The drafts are linked and the configurations' copies follow in the same transaction. `expectUpdatedAt`: the request the caller read — any write
 * since is a CONFLICT, not lost under this one.
 */
export async function patchRequest(tenantId: string, id: string, actor: Actor, patch: {
  header?: unknown; lines?: unknown[]; expectUpdatedAt: Date;
}): Promise<{ updatedAt: Date }> {
  customerOnly(actor);
  // What is stored is what parsed, never the caller's object as given.
  let patchHeader: z.infer<typeof PortalHeaderZ> | undefined;
  let lines: RequestLine[] | undefined;
  if (patch.header) {
    const r = PortalHeaderZ.strict().safeParse(patch.header);
    if (!r.success) throw bad("PATCH_NOT_EDITABLE", issues(r.error));
    patchHeader = r.data;
  }
  if (patch.lines) {
    const r = z.array(RequestLineZ).max(500).safeParse(patch.lines);
    if (!r.success) throw bad("PATCH_NOT_EDITABLE", issues(r.error));
    lines = r.data;
  }
  await assertRequestWritable(tenantId, id, actor);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, tenantId, id);
    if (row.updatedAt.getTime() !== patch.expectUpdatedAt.getTime())
      throw new ORPCError("CONFLICT", { message: t("REQUEST_STALE") });
    const header = { ...row.header, ...patchHeader };
    if (!hasReference(header)) throw bad("REQUEST_NO_REFERENCE");
    if (lines) await linkConfigs(tx, tenantId, id, actor, lines);
    const [u] = await tx.update(request).set({ header, ...(lines ? { lines } : {}), updatedAt: dbNow })
      .where(eq(request.id, id)).returning({ updatedAt: request.updatedAt });
    return { updatedAt: u!.updatedAt };
  });
}

/**
 * A customer's private request deleted, with its configurations, events and files (cascade). A sent one is declined
 * by staff, never deleted: it is the supplier's record too.
 */
export async function deleteRequest(tenantId: string, id: string, actor: Actor): Promise<void> {
  customerOnly(actor);
  await assertRequestWritable(tenantId, id, actor);
  const gone = await db.delete(request)
    .where(and(eq(request.id, id), eq(request.tenantId, tenantId), eq(request.status, "private")))
    .returning({ id: request.id });
  if (!gone.length) throw new ORPCError("CONFLICT", { message: t("REQUEST_STALE") });
}
