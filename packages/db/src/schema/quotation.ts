import { sql } from "drizzle-orm";
import {
  check, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Val } from "@confire/config-engine";
import { bytea } from "./bytea.ts";
import { configuration, type ProjectInputs } from "./configurator.ts";
import type { RequestStatus } from "../lifecycle.ts";

// The request: a portal customer's quotation, from its draft through posting to where SAP has taken the order (spec
// 2026-12-08-requests-design.md, 2026-12-11-no-quotation-table-design.md). SAP keeps the quotation itself: Confire
// stores none of its fields. Configurations price their configured lines (spec 2026-12-07-configure-lines-design.md).

// --- SAP's header and lines ------------------------------------------------------------------------------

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
/** What a customer may edit on its own request: its CardCode is its company's, locked. */
export const PortalHeaderZ = QuotationHeaderZ.pick({ NumAtCard: true, Comments: true });
/** A request's line, with SAP's DocumentLine field names (spec 2026-12-07-configure-lines-design.md §5.2): what a
 *  customer may write, exactly — never a price. `U_CF_Config` tags a line with its configuration. */
export const RequestLineZ = z.object({
  ItemCode: z.string().trim().min(1).max(50),
  Quantity: z.number().positive(),
  ItemDescription: z.string().max(100).optional(),
  WarehouseCode: z.string().max(8).optional(),
  Width1: z.number().nonnegative().optional(),
  Lengh1: z.number().nonnegative().optional(),
  U_CF_Config: z.uuid().optional(),
}).strict();
export type QuotationHeader = z.infer<typeof QuotationHeaderZ>;
export type RequestLine = z.infer<typeof RequestLineZ>;
/** A quotation line as the create form, SAP or the post hold it: SAP's DocumentLine fields. What else it
 *  carries SAP judges at posting (entity-write.ts); the engine keeps only its scalar fields (engineRows). */
// Nullable: a SAP line read back says null for what it lacks, and a line whose item changed clears its price.
export const DocLineZ = z.object({
  ItemCode: z.string().trim().min(1).max(50),
  Quantity: z.number().nonnegative(),
  UnitPrice: z.number().nullish(),
  U_CF_CalcPrice: z.number().nullish(),
  U_CF_Config: z.uuid().nullish(),
  LineType: z.string().nullish(),
}).loose();
export type DocLine = z.infer<typeof DocLineZ>;

// --- the request: a portal customer's quotation before SAP -------------------------------------------------

// `status` and the SAP pointer are written only by lifecycle.ts; header, lines and the row's deletion only by
// requests/requests.ts. Posting keeps the row (spec 2026-12-11-no-quotation-table-design.md §4.1): it points at the
// SAP quotation and carries the customer's whole lifecycle, which the customer always sees.
export const request = pgTable(
  "request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    // The fence: the creating company's, locked; header.CardCode always equals it.
    cardCode: text("card_code").notNull(),
    // List fields off the header, in the same UPDATE: staff's list and notification routing.
    cardName: text("card_name"),
    salesPersonCode: integer("sales_person_code"),
    header: jsonb("header").$type<QuotationHeader>().notNull(),
    lines: jsonb("lines").$type<RequestLine[]>().notNull().default([]),
    status: text("status").$type<RequestStatus>().notNull().default("draft"),
    statusAt: timestamp("status_at", { withTimezone: true }).notNull().defaultNow(),
    // The SAP quotation it was posted as: a pointer, never a copy of SAP's fields. A DocEntry means nothing in
    // another company. Null until posted; set together.
    b1DocEntry: integer("b1_doc_entry"),
    b1Company: text("b1_company"),
    quotedAt: timestamp("quoted_at", { withTimezone: true }),
    // The DocDate of the SAP or Beas document behind the furthest status past `quoted`: the walk's 12-month window
    // and the portal's sub-line. Written by `enterFixed`.
    sapStatusAt: date("sap_status_at", { mode: "string" }),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("request_tenant_status_idx").on(t.tenantId, t.status), index("request_tenant_card_idx").on(t.tenantId, t.cardCode),
    uniqueIndex("request_b1_doc_uq").on(t.tenantId, t.b1Company, t.b1DocEntry).where(sql`${t.b1DocEntry} is not null`),
    check("request_b1_pointer_ck", sql`(${t.b1DocEntry} is null) = (${t.b1Company} is null)`),
  ],
);
export type RequestRow = typeof request.$inferSelect;

// --- its timeline ----------------------------------------------------------------------------------------

/** A status change is one kind, `moved`, whatever moved it; a request's decline is one too (to `declined`).
 *  `submitted` / `withdrawn` flip a request between `draft` and `submitted`. */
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
/** Every block's inputs, by configuration id, frozen when the request reaches staff (`submitted`, a
 *  client's move) or is quoted, with the figures the client saw. What `revised` diffs against. */
/** `header`: on a `submitted` event, the reference and comments the customer sent — its own words, which it keeps
 *  reading while staff work on the request (portal/orpc/requests.ts). */
export type FrozenInputs = {
  inputs?: Record<string, ProjectInputs>; prices?: Record<string, PortalPrice[]>; header?: Pick<QuotationHeader, "NumAtCard" | "Comments">;
};
/** A `moved` event's own part: where to, from where, and who moved it — staff, the client, or a SAP or Beas
 *  document (`sap`). The rest of its payload is what the step needs. */
export type MoveRef = { to: string; from: string; by: "staff" | "client" | "sap" };
/** Entering `quoted` (posting): the quotation, in `company`, and every block's inputs. */
export type QuotedPayload = {
  docEntry: number; docNum: number | null; value: number; inputs: Record<string, ProjectInputs>; company: string | null;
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

// Append-only, a request's. lifecycle.ts writes every `moved` event in the same transaction as the guarded status
// UPDATE. `visibility` is the portal fence: the portal reads `external` only, in SQL. (The table keeps its name:
// renaming is churn.)
export const quotationEvent = pgTable(
  "quotation_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    requestId: uuid("request_id").notNull().references(() => request.id, { onDelete: "cascade" }),
    // The block an event is about (`revised`); null for the request's own.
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
    index("quotation_event_request_idx").on(t.requestId, t.at),
    // a block's delete sets its events' configuration_id null: without this it scans the table
    index("quotation_event_configuration_idx").on(t.configurationId),
  ],
);
export type QuotationEvent = typeof quotationEvent.$inferSelect;

// --- its files -------------------------------------------------------------------------------------------

// Attachments in Postgres: a request's files, and the tenant's branding logo (no request — the one row GET /files/:id
// serves without a session). Append-only like the timeline: nothing deletes a file. A request's are written only by
// lifecycle.ts.
// ponytail: bytea in the main database; move `data` to S3-compatible storage (Bun's S3Client) when database
//           size or backups hurt.
export const quotationFile = pgTable(
  "quotation_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: text("tenant_id").notNull(),
    requestId: uuid("request_id").references(() => request.id, { onDelete: "cascade" }),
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
  (t) => [index("quotation_file_request_idx").on(t.requestId)],
);
