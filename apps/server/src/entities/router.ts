import { ORPCError } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { canWrite, ListQueryZ } from "@confire/db";
import { rowsOf } from "@confire/b1";
import { requireSap, userProcedure } from "../orpc/base.ts";
import { DEFAULT_PAGE, tenantConnector, viaB1 } from "../sap/b1.ts";
import { beasSchemas, entitySchema, toConstraints } from "./entity-meta.ts";
import { compileList } from "./entity-list.ts";
import { BEAS_ENTITIES, profileOf, PRINTABLE } from "./entity-profiles.ts";
import { buildCopy, draftConstraints, flowsFrom } from "./doc-copy.ts";
import { assertCopyAccess, CopyInputZ, CopyZ, EntityZ, KeyZ, planCopy, postWrite, prepareWrite } from "./entity-write.ts";
import { printDocument } from "../documents/print.ts";
import { quotationsBehind } from "../lifecycle/doc-chain.ts";
import { afterPost, quotationsOf } from "../documents/document-mail.ts";
import { sidesOf } from "../lifecycle/lifecycle.ts";
import type { DocumentMailType, SapAccess } from "@confire/db";
import { bad, readOne, readRows } from "./entity-read.ts";
import { t } from "../platform/i18n/index.ts";
import { salesPersonOf, withMine } from "../views/ui-views.ts";
import { assertSap, isCustomerHelp } from "../access/sap-access.ts";

// The B1 entity surface: read an entity's constraints, page rows, open one row — for any entity
// set. Which entities a user can *browse* is the web's declared feature registry; this router does
// not enumerate B1 for them any more. Writing is different: update/create/copy need the user's Write on the
// set (sap-access.ts), and change only the fields its entity-profiles.ts profile names, plus U_ (the
// `profile` field rule). That rule lives in entity-write.ts, shared with the assistant's b1.* tools, not in
// whether a page happened to draw a button. Every read needs the user's Read on its set (sap-access.ts;
// a Beas set by its own name), the customer value help's own query aside (isCustomerHelp).
//
// userProcedure throughout: a portal customer never reaches these pages — userProcedure refuses an
// external role.

const b1Of = async (tenantId: string) => (await tenantConnector(tenantId)).b1;
/** Where an entity page reads: a BEAS_ENTITIES set on the Beas transport with Beas' schema (read-only:
 *  no write procedure takes it), anything else on B1's. */
async function sourceOf(tenantId: string, entity: string, refresh?: boolean) {
  const c = await tenantConnector(tenantId);
  if (!BEAS_ENTITIES.has(entity))
    return { ...c, tr: c.b1, beas: false, schema: await viaB1(() => entitySchema(tenantId, c.b1, entity, refresh)).catch(bad) };
  const schema = (await viaB1(() => beasSchemas(tenantId, c.beas, refresh))).find((s) => s.name === entity);
  if (!schema) throw new ORPCError("NOT_FOUND", { message: t("ENTITY_SET_UNKNOWN", entity) });
  return { ...c, tr: c.beas, beas: true, schema };
}

const writeCtx = async (c: { tenantId: string; userId: string; sapAccess: () => Promise<SapAccess> }) =>
  ({ tenantId: c.tenantId, userId: c.userId, access: await c.sapAccess(), ...(await tenantConnector(c.tenantId)) });

export const entitiesRouter = {
  /** One entity's field constraints (Beas' /api/metadata/{Entity}), the write rule folded in as
   *  Editable/Required. Cached with the schema; `refresh` re-reads $metadata.
   *
   *  Field *shape* read from sap_cache in Postgres. The configurator's quote page renders a
   *  Quotations draft with it, and every value-help dialog over a B1 entity adds that entity's
   *  undeclared fields as hidden columns from it. No row comes back through here. */
  metadata: userProcedure
    .input(z.object({ entity: EntityZ, refresh: z.boolean().optional() }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const { schema } = await sourceOf(context.tenantId, input.entity, input.refresh);
      const access = await context.sapAccess();
      // Without Write the profile is not the user's: nothing editable, `writable: false`.
      return {
        ...toConstraints(schema, canWrite(access, input.entity) ? profileOf(input.entity) : undefined),
        printable: PRINTABLE.has(input.entity),
        flows: flowsFrom(input.entity).filter((f) => canWrite(access, f.target)).map((f) => ({ target: f.target, label: f.label })),
      };
    }),

  /** One page of rows for a list query. The query is compiled to OData here — the browser never
   *  sends a filter string.
   *
   *  The configurator's customer value help (BusinessPartners, in ConfigProcessPage) and the B1
   *  lists both read through here. EntityZ is any entity set name: the user's Read on it is the fence. */
  rows: userProcedure
    .meta(openapi({
      summary: "Read SAP records",
      description: "One page of an SAP Business One entity set, read live through the workspace's agent: Quotations, Orders, BusinessPartners and the rest. `query.select` names the fields (SAP's own names: DocNum, CardCode, CardName, DocDate, DocTotal, DocumentStatus…), `query.filter` narrows (eq, ne, in, contains, ge/le on dates), `query.search` is free text over string fields. Enum values are SAP's member names (bost_Open, cCustomer). Fails when SAP is unreachable.",
    }))
    .input(z.object({
      entity: EntityZ,
      query: ListQueryZ,
      /** sealed @odata.nextLink from the previous page; absent = first page. There is no
       *  page-size input: B1_PAGE_SIZE (DEFAULT_PAGE) is the one knob, so a client cannot ask for a page the
       *  Service Layer would silently truncate. */
      cursor: z.string().optional(),
      /** ask B1 for the total in the same read; only worth it on the first page */
      count: z.boolean().optional(),
    }))
    .handler(async ({ input, context }) => {
      // Every staff member may pick a customer (spec call 5): the help's own narrow query needs no Read.
      const help = isCustomerHelp(input.entity, input.query);
      if (!help) await assertSap(context, "read", input.entity);
      const { tr, beas, schema, companyDb } = await sourceOf(context.tenantId, input.entity);
      // A list's "Assigned to me": `mine` is the caller's sales employee, read only when asked for.
      const query = input.query.filter.some((c) => c.field === "mine")
        ? withMine(input.query, await salesPersonOf(context.tenantId, context.userId))
        : input.query;
      const page = await readRows(tr, schema, input.entity, { ...input, query, pageSize: DEFAULT_PAGE, beas },
        // readRows follows a cursor and ignores the query, so the help's cursors are sealed apart:
        // a wide BusinessPartners cursor replayed beside a help-shaped query is CURSOR_OTHER_LIST.
        { tenantId: context.tenantId, key: help ? "customer-help" : "internal" });
      // A quotation's step is Confire's, not SAP's: `QuotationId`/`Step` ride on the row (quotations.rows too).
      // ponytail: quotations only — an order or invoice would walk its chain per row
      // (quotationsBehind); add it when a later document's list needs it.
      if (input.entity !== "Quotations" || !page.rows.length) return page;
      const sides = await sidesOf(context.tenantId, companyDb, page.rows.map((r) => Number(r.DocEntry)));
      return { ...page, rows: page.rows.map((r): Record<string, unknown> => {
        const s = sides.get(Number(r.DocEntry));
        return { ...r, QuotationId: s?.id ?? null, Step: s?.step ?? null };
      }) };
    }),

  /** One row, with its ETag — which is what makes an edit safe. */
  one: userProcedure
    .input(z.object({ entity: EntityZ, key: KeyZ }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const { tr, beas, schema } = await sourceOf(context.tenantId, input.entity);
      return readOne(tr, schema, input.entity, input.key, beas);
    }),

  /** First/previous/next/last record, walking the single key field the way Beas' record navigation
   *  does: `gt`/`lt` the current key, ordered by it, one row. A composite-key entity has no single
   *  order to walk, so it answers null. `key` is absent for first/last. */
  neighbor: userProcedure
    .input(z.object({ entity: EntityZ, key: KeyZ.optional(), dir: z.enum(["first", "prev", "next", "last"]) }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const { tr, beas, schema } = await sourceOf(context.tenantId, input.entity);
      const [field] = schema.keys;
      if (!field || schema.keys.length !== 1) return { key: null };
      const back = input.dir === "prev" || input.dir === "last";
      const from = input.dir === "prev" || input.dir === "next";
      if (from && (input.key === undefined || typeof input.key === "object"))
        throw new ORPCError("BAD_REQUEST", { message: t("ENTITY_NEIGHBOUR_NEEDS_KEY") });
      let q;
      try {
        q = compileList(schema, {
          select: [field],
          filter: from ? [{ field, op: back ? "lt" : "gt", value: input.key as string | number }] : [],
          orderby: [{ field, dir: back ? "desc" : "asc" }],
        }, { pageSize: 1, beas });
      } catch (e) {
        return bad(e);
      }
      const res = await viaB1(() => tr.readEntitySet(input.entity, { ...q, top: 1 }));
      const hit = rowsOf(res.data)[0]?.[field];
      return { key: hit === undefined || hit === null ? null : (hit as string | number) };
    }),

  /** Update. Requires the ETag read back with the row: without If-Match a concurrent
   *  edit is a silent overwrite, and B1 answers a stale one with 412 -> CONFLICT. */
  update: userProcedure
    .input(z.object({
      entity: EntityZ,
      key: KeyZ,
      etag: z.string().min(1),
      data: z.record(z.string(), z.unknown()),
    }))
    .handler(async ({ input, context }) => {
      // A quotation's page saves through quotations.update, its one writer (its configured lines).
      if (input.entity === "Quotations") throw new ORPCError("BAD_REQUEST", { message: t("QUOTE_UPDATE_ELSEWHERE") });
      const ctx = await writeCtx(context);
      const { row, etag } = await postWrite(ctx, await prepareWrite(ctx, "profile", { op: "update", ...input }));
      return { row, etag };
    }),

  /** Create. `prefer: representation` means the created document comes back in one call.
   *  `notify`: email the document to the customer (document-mail spec §5.3) — a sales document only;
   *  absent is no. A created document descends from no quotation; a created quotation is itself one (its side,
   *  as post.ts lands its own). */
  create: userProcedure
    .input(z.object({ entity: EntityZ, data: z.record(z.string(), z.unknown()), notify: z.boolean().optional() }))
    .handler(async ({ input, context }) => {
      if (input.notify && !PRINTABLE.has(input.entity))
        throw new ORPCError("BAD_REQUEST", { message: t("DOCUMENT_MAIL_NOT_PRINTABLE", input.entity) });
      const ctx = await writeCtx(context);
      const { b1, companyDb } = ctx;
      const { row, etag } = await postWrite(ctx, await prepareWrite(ctx, "profile", { op: "create", entity: input.entity, data: input.data }));
      const mail = input.notify ? await afterPost({
        tenantId: context.tenantId, userId: context.userId, b1, companyDb, entity: input.entity as DocumentMailType, doc: row,
        quotations: async () => (input.entity === "Quotations" ? quotationsOf(context.tenantId, context.userId, [Number(row.DocEntry)]) : []),
      }) : null;
      return { row, etag, mail };
    }),

  /** The copy's draft page: the target document `copy` would post, unposted, and the form it is
   *  drawn with — the target's fields, editable only where `copy` takes a change (CopyHeaderZ, a
   *  line's quantity). DeliveryNotes and Invoices stay read-only targets: this is their only form.
   *  `newItems`: the configured parts posting it makes items of first (planCopy). */
  copyDraft: userProcedure
    .input(CopyZ)
    .handler(async ({ input, context }) => {
      assertCopyAccess(await context.sapAccess(), input);
      const b1 = await b1Of(context.tenantId);
      const { flow, sources, make } = await planCopy(b1, input);
      const schema = await viaB1(() => entitySchema(context.tenantId, b1, flow.target)).catch(bad);
      let draft;
      try {
        draft = buildCopy(flow, sources);
      } catch (e) {
        return bad(e);
      }
      return {
        draft,
        newItems: make.map((m) => m.code),
        constraints: { ...draftConstraints(toConstraints(schema, undefined)), printable: false, flows: [] as { target: string; label: string }[] },
      };
    }),

  /** Order -> Delivery -> Invoice and friends. The target lines carry BaseType/BaseEntry/BaseLine,
   *  which is what makes B1 close the source lines instead of creating an unlinked document.
   *  Several sources of one business partner merge into one target. The draft page's changes ride
   *  along: the header allowlist, and `lines` — the kept lines with their quantities. */
  copy: userProcedure
    .input(CopyInputZ.extend({ notify: z.boolean().optional() }))
    .handler(async ({ input: { notify, ...input }, context }) => {
      const ctx = await writeCtx(context);
      const { b1, companyDb } = ctx;
      const { entity, row } = await postWrite(ctx, await prepareWrite(ctx, "profile", { op: "copy", input }));
      // Every copy target is a sales document. Its quotations: those its sources descend from, in this
      // company (document-mail spec §5.6).
      const mail = notify ? await afterPost({
        tenantId: context.tenantId, userId: context.userId, b1, companyDb, entity: entity as DocumentMailType, doc: row,
        quotations: async () => quotationsOf(context.tenantId, context.userId, await viaB1(() =>
          quotationsBehind(b1, input.docEntries.map((docEntry) => ({ entity: input.sourceEntity as DocumentMailType, docEntry }))))),
      }) : null;
      return { entity, docEntry: Number(row.DocEntry), docNum: row.DocNum ?? null, row, mail };
    }),

  /** Close a quotation (spec §7.3): `POST Quotations(n)/Close`. Quotations only — the one document
   *  Confire writes — and the agent allowlists the action name again on its side. A re-quote of a
   *  closed quotation posts a new one, so closing is how staff say "start over in SAP".
   *  ponytail: unverified (spec §16) — what B1 answers a Close on a quotation already closed. */
  close: userProcedure
    .input(z.object({ entity: z.literal("Quotations"), key: z.number().int() }))
    .use(requireSap("write").adaptInput((i: { entity: string }) => i.entity))
    .handler(async ({ input, context }) => {
      const b1 = await b1Of(context.tenantId);
      await viaB1(() => b1.action(input.entity, input.key, "Close"));
      const fresh = await viaB1(() => b1.readEntity(input.entity, input.key));
      return { row: fresh.data as Record<string, unknown>, etag: fresh.etag ?? null };
    }),

  /** The document's own SAP print layout, rendered by the API Gateway on-prem and returned as
   *  base64. PRINTABLE is the gate, and the agent allowlists the route again on its side. */
  print: userProcedure
    .input(z.object({ entity: EntityZ, docEntry: z.number().int() }))
    .use(requireSap("read").adaptInput((i: { entity: string }) => i.entity))
    .handler(({ input, context }) => printDocument(context.tenantId, input.entity, input.docEntry)),
};
