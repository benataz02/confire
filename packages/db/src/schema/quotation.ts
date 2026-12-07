import { sql } from "drizzle-orm";
import {
  boolean, date, index, integer, jsonb, numeric, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Val } from "@confire/config-engine";
import { bytea } from "./bytea.ts";
import { configuration, type ProjectInputs } from "./configurator.ts";

// The quotation: Confire's one record for sales work (spec 2026-12-06-quotations-design.md §5.1). Confire's
// side of a SAP quotation, or the whole of one not yet posted. A configuration is a configured block inside one.

// --- the draft: the quotation while unposted -------------------------------------------------------------

/** The header with SAP's field names: `ENTITY_PROFILES.Quotations.editable`. */
export const QuotationHeaderZ = z.object({
  CardCode: z.string().min(1).max(15).optional(),
  CardName: z.string().max(100).optional(),
  DocDate: z.iso.date().optional(),
  DocDueDate: z.iso.date().optional(),
  Comments: z.string().max(254).optional(),
  SalesPersonCode: z.number().int().optional(),
  DocCurrency: z.string().max(3).optional(),
  NumAtCard: z.string().max(100).optional(),
}).strict();
/** A staff draft's header edit: `null` clears the customer, a date or the sales employee (a draft may have no
 *  customer yet; posting asks for one). A posted quotation's update takes QuotationHeaderZ's, never a clear. */
export const DraftHeaderPatchZ = QuotationHeaderZ.partial().extend({
  CardCode: QuotationHeaderZ.shape.CardCode.unwrap().nullable().optional(),
  DocDate: QuotationHeaderZ.shape.DocDate.unwrap().nullable().optional(),
  DocDueDate: QuotationHeaderZ.shape.DocDueDate.unwrap().nullable().optional(),
  SalesPersonCode: QuotationHeaderZ.shape.SalesPersonCode.unwrap().nullable().optional(),
}).strict();
export type DraftHeaderPatch = z.infer<typeof DraftHeaderPatchZ>;
/** What a customer may edit on its own draft: its CardCode is its company's, locked. */
export const PortalHeaderZ = QuotationHeaderZ.pick({ NumAtCard: true, Comments: true });
/** A plain line (an existing item, or a new one SAP will get at posting), or a configured block, whose
 *  position among the plain lines is its line here; its real lines are never stored (§5.3). */
export const DraftLineZ = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("item"), ItemCode: z.string().min(1).max(50), ItemDescription: z.string().max(100), Quantity: z.number().positive(), UnitPrice: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal("new"), ItemDescription: z.string().min(1).max(100), Quantity: z.number().positive(), code: z.string().max(50).optional(), UnitPrice: z.number().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal("block"), configId: z.uuid() }).strict(),
]);
export const QuotationDraftZ = z.object({ header: QuotationHeaderZ, lines: z.array(DraftLineZ).max(500) });
export type QuotationDraft = z.infer<typeof QuotationDraftZ>;
export type QuotationHeader = z.infer<typeof QuotationHeaderZ>;
export type DraftLine = z.infer<typeof DraftLineZ>;
/** One of a block's lines as computed live (a draft) or read back from SAP (posted). */
export type BlockLine = { ItemCode: string; ItemDescription: string; Quantity: number; UnitPrice: number | null; LineTotal: number | null; alternative: boolean };
/** The one line shape the form reads, for a draft and a posted quotation alike. A block's `issue`: why its lines
 *  could not be built now (it does not quote yet, its price list is unread), null when they were or it is not
 *  calculated. */
export type ViewLine =
  | { kind: "item" | "new"; lineNum: number | null; ItemCode: string | null; ItemDescription: string; Quantity: number; UnitPrice: number | null; LineTotal: number | null; code: string | null }
  | { kind: "block"; configId: string; name: string; modelId: string; calculated: boolean; lines: BlockLine[]; issue: string | null };

// --- the record ------------------------------------------------------------------------------------------

// Step columns are written only by lifecycle.ts; the rest only by the server's quotations/ module. A row exists
// for every draft, and for a quotation made in the SAP client from Confire's first write that needs one.
export const quotation = pgTable(
  "quotation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    // Drafted in the portal: its CardCode is the creating company's, locked.
    fromPortal: boolean("from_portal").notNull().default(false),
    // The master while unposted, null once posted (SAP is then).
    draft: jsonb("draft").$type<QuotationDraft>(),
    // The customer's draft not yet submitted. Staff never see one. A column so lists filter it in SQL.
    clientPrivate: boolean("client_private").notNull().default(false),
    // Staff-side list fields: from `draft` in the same UPDATE before posting, from Confire's every SAP read or
    // write of the document after. Board, home figures and notification routing; never the portal fence.
    // shortcut: an edit made in the SAP client shows on the board after Confire next reads that quotation;
    //           read the fields from sap_cache if that lag hurts.
    cardCode: text("card_code"),
    cardName: text("card_name"),
    salesPersonCode: integer("sales_person_code"),
    docNum: integer("doc_num"),
    docTotal: numeric("doc_total", { precision: 18, scale: 4 }),
    currency: text("currency"),
    step: text("step").notNull(),
    stepAt: timestamp("step_at", { withTimezone: true }).notNull().defaultNow(),
    // The SAP quotation. A DocEntry means nothing in another company (`b1Company`): there no link shows.
    b1DocEntry: integer("b1_doc_entry"),
    b1Company: text("b1_company"),
    quotedAt: timestamp("quoted_at", { withTimezone: true }),
    // The DocDate of the SAP or Beas document behind the furthest fixed step past `quoted`, for the portal
    // home's sub-line and the walk's 12-month window. Written by `enterFixed`.
    sapStepAt: date("sap_step_at", { mode: "string" }),
    // Null when the side was created lazily off a SAP read nobody in particular made.
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("quotation_tenant_step_idx").on(t.tenantId, t.step),
    index("quotation_tenant_card_idx").on(t.tenantId, t.cardCode),
    // One Confire side per SAP quotation, an unknown company (null) included: coalesce stands in for NULLS NOT
    // DISTINCT, which drizzle offers on unique constraints only, and a constraint cannot be partial.
    uniqueIndex("quotation_b1_doc_uq").on(t.tenantId, sql`coalesce(${t.b1Company}, '')`, t.b1DocEntry)
      .where(sql`${t.b1DocEntry} is not null`),
  ],
);
export type Quotation = typeof quotation.$inferSelect;

// --- its timeline ----------------------------------------------------------------------------------------

/** A step change is one kind, `moved`, whatever moved it. `submitted` / `withdrawn` flip a portal draft's
 *  `client_private` (they are not moves). */
export const QUOTATION_EVENT_KINDS = ["created", "moved", "submitted", "withdrawn", "revised", "comment", "file", "document_sent"] as const;
export type QuotationEventKind = (typeof QUOTATION_EVENT_KINDS)[number];
/** Indicative figures per batch quantity: what the client saw at submit. `from`: several candidates, so the
 *  cheapest one. */
export type PortalPrice = { batchQty: number; unitPrice: number; total: number; from: boolean };
/** One block's change against its frozen inputs (a `revised` event carries its `configurationId`). */
export type RevisionDiff = {
  entries: Record<string, [Val | undefined, Val | undefined]>;
  batches?: [number[], number[]];
  /** row counts, before and after, for every table whose rows changed */
  tables: Record<string, [number, number]>;
};
/** Every block's inputs, by configuration id, frozen when the quotation reaches staff (`submitted`, a
 *  client's move) or is quoted, with the figures the client saw. What `revised` diffs against. */
/** `header`: on a `submitted` event, the reference and comments the customer sent — its own words, which it keeps
 *  reading while staff work on the draft (portal/orpc/quotations.ts portalView). */
export type FrozenInputs = {
  inputs?: Record<string, ProjectInputs>; prices?: Record<string, PortalPrice[]>; header?: Pick<QuotationHeader, "NumAtCard" | "Comments">;
};
/** A `moved` event's own part: where to, from where, and who moved it — staff, the client, or a SAP or Beas
 *  document (`sap`). The rest of its payload is what the step needs. */
export type MoveRef = { to: string; from: string; by: "staff" | "client" | "sap" };
/** Entering `quoted`: the quotation, in `company`, and every block's inputs. `blockKeys`: each block's key at
 *  this quote (quotations/post.ts blockKey) — what the lines it has in SAP were built from, so an update after a
 *  reopen rewrites the blocks changed since and sends every other line back as it is. */
export type QuotedPayload = {
  docEntry: number; docNum: number | null; value: number; mode: "created" | "updated";
  inputs: Record<string, ProjectInputs>; company: string | null; blockKeys?: Record<string, string>;
};
/** A fixed step past `quoted`: the SAP or Beas document that moved it there (`Orders`, `Workorder`,
 *  `DeliveryNotes`, `Invoices`, `Reclamation`). */
export type SapStepPayload = { entity: string; docEntry: number; docNum: number | null; docDate: string; company: string };
export type DocumentSentPayload = {
  entity: string; docEntry: number; docNum: number | null; company: string | null; fileId: string; to: string[]; error?: string;
};
export type MovedPayload = MoveRef & (QuotedPayload | SapStepPayload | FrozenInputs);
/** `payload` per kind. */
export type QuotationEventPayload =
  | MovedPayload
  /** `submitted` */
  | FrozenInputs
  | RevisionDiff
  | { fileId: string; name: string; size: number }
  /** `created` from the assistant's panel, or over MCP by the user's own AI */
  | { via: "assistant" | "mcp" }
  /** `document_sent`: the PDF as sent is `fileId`; `to` the addresses the mail went to, empty when it did not
   *  go, and `error` why not — staff only (the portal's copy drops it) */
  | DocumentSentPayload;

// Append-only. lifecycle.ts writes every `moved` event in the same transaction as the guarded step UPDATE.
// `visibility` is the portal fence: the portal reads `external` only, in SQL.
export const quotationEvent = pgTable(
  "quotation_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    quotationId: uuid("quotation_id").notNull().references(() => quotation.id, { onDelete: "cascade" }),
    // The block an event is about (`revised`); null for the quotation's own.
    configurationId: uuid("configuration_id").references(() => configuration.id, { onDelete: "set null" }),
    // clock_timestamp(), not now(): now() is the transaction's start, and a move writes `revised` and its own
    // event in one transaction — they must not tie on the timeline.
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    kind: text("kind").$type<QuotationEventKind>().notNull(),
    actorUserId: text("actor_user_id"),
    actorSide: text("actor_side").$type<"internal" | "external">().notNull(),
    visibility: text("visibility").$type<"external" | "internal">().notNull().default("external"),
    note: text("note"),
    payload: jsonb("payload").$type<QuotationEventPayload>(),
    // A notification that failed lands here instead of failing the request.
    mailError: text("mail_error"),
    // Who its notification mail went to (by their own switches), so the timeline can say so.
    mailedTo: text("mailed_to").array(),
  },
  (t) => [
    index("quotation_event_quotation_idx").on(t.quotationId, t.at),
    // a block's delete sets its events' configuration_id null: without this it scans the table
    index("quotation_event_configuration_idx").on(t.configurationId),
  ],
);
export type QuotationEvent = typeof quotationEvent.$inferSelect;

// --- its files -------------------------------------------------------------------------------------------

// Attachments in Postgres: a quotation's files, and the tenant's branding logo (`quotationId` null — the one
// row GET /files/:id serves without a session). Append-only like the timeline: nothing deletes a file. A
// quotation's are written only by lifecycle.ts.
// ponytail: bytea in the main database; move `data` to S3-compatible storage (Bun's S3Client) when database
//           size or backups hurt.
export const quotationFile = pgTable(
  "quotation_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    quotationId: uuid("quotation_id").references(() => quotation.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").references(() => quotationEvent.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    uploadedBy: text("uploaded_by"),
    // The download fence, as on the event: the portal serves `external` files only.
    visibility: text("visibility").$type<"external" | "internal">().notNull().default("external"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("quotation_file_quotation_idx").on(t.quotationId)],
);
