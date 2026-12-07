import { businessPartners } from "./business-partners.tsx";
import { documentFeature } from "./documents.tsx";
import { items } from "./items.tsx";
import { reclamations } from "./reclamations.ts";
import type { EntityFeature } from "@confire/ui/types.ts";

// The declared set of B1 entities. This IS the B1 surface of the app: the SAP set routes (`/<slug>/<Entity>`) accept only
// these, and the side nav and the shellbar search list them. Quotations are not listed: their list is the Quotations
// page (docs/quotations), drafts and SAP's alike, and /Quotations redirects there; a posted quotation is a record here
// (`/Quotations/<DocEntry>`, b1Feature). Adding an entity (or a Beas one — the transport is the same) is one more
// feature here. Every copy target (doc-copy.ts' DOCUMENT_FLOWS)
// and every document a project's timeline links is one of these documents, so Copy to and Open never
// lead to a page that is not here.

// Problems stay on the fields. The title's messages button is for pages whose problems are not a
// field (the model builder, the configurator).
const DOCUMENTS = [
  documentFeature("Orders", { label: "Sales orders", one: "sales order", icon: "sales-order" }),
  documentFeature("DeliveryNotes", { label: "Deliveries", one: "delivery", icon: "shipping-status" }),
  documentFeature("Invoices", { label: "A/R invoices", one: "A/R invoice", icon: "monitor-payments" }),
];
/** The marketing documents (a DocumentStatus to be open), as opposed to master data. */
export const B1_DOCUMENTS = new Set(DOCUMENTS.map((f) => f.entity));
/** Beas' pages: shown only when the tenant's agent serves Beas (`me.beas`). */
const BEAS = [reclamations];
export const BEAS_PAGES = new Set(BEAS.map((f) => f.entity));

const page = (f: EntityFeature): EntityFeature => ({ ...f, detail: { ...f.detail, noMessages: true } });

export const B1_FEATURES: Record<string, EntityFeature> = Object.fromEntries(
  [...DOCUMENTS, businessPartners, items, ...BEAS].map((f) => [f.entity, page(f)]),
);

/** SAP's quotations as records: a posted quotation's page. */
const QUOTATIONS = page(documentFeature("Quotations", { label: "Quotations", one: "quotation", icon: "sales-quote" }));

/** The feature a SAP set's record page draws: a listed one's, or a posted quotation's. */
export const b1Feature = (entity: string): EntityFeature | undefined => (entity === "Quotations" ? QUOTATIONS : B1_FEATURES[entity]);
