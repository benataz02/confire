import { cfl } from "@confire/ui/cfl/cfl-configs.ts";
import type { EntityFeature } from "@confire/ui/types.ts";
import { upper } from "@confire/ui/format.ts";
import { BpPortalSection, InviteToPortal } from "../../components/portal/BpPortal.tsx";
import { MINE_FILTER } from "./documents.tsx";

// Business partners, declared. CardCode and CardType are requiredOnCreate but not in the write
// allowlist, so metadata makes them editable while creating and read-only after — nothing here
// has to say so.

export const businessPartners: EntityFeature = {
  entity: "BusinessPartners",
  label: "Business partners",
  icon: "customer",
  keyField: "CardCode",
  list: {
    tableId: "b1:BusinessPartners",
    title: "Business partners",
    columns: [
      { key: "CardCode", width: 140 },
      { key: "CardName" },
      { key: "CardType", width: 120, groupable: true },
      { key: "Phone1", width: 150 },
      { key: "EmailAddress" },
      { key: "City", groupable: true },
      { key: "Currency", width: 90, hidden: true },
    ],
    filterFields: [
      { key: "CardCode" },
      { key: "CardName" },
      { key: "CardType" },
      // Hidden, for the seeded views: Active (not frozen) and Assigned to me.
      { key: "Frozen", visible: false },
      MINE_FILTER,
    ],
  },
  detail: {
    header: {
      titleField: "CardName",
      subtitleFields: ["CardCode", "CardType"],
      createTitle: "New business partner",
      // Customers and leads only (spec §5.1); the server re-reads the BP and refuses the rest anyway.
      actions: ({ formData, isNew, isEditMode }) =>
        isNew || isEditMode || formData.CardType === "cSupplier" ? null : (
          <InviteToPortal cardCode={String(formData.CardCode)} cardName={String(formData.CardName ?? formData.CardCode)} />
        ),
    },
    sections: [
      {
        id: "general",
        label: "General",
        groups: [
          { id: "identity", label: "Business partner", fields: [{ key: "CardCode" }, { key: "CardName", onChange: upper("CardName") }, { key: "CardType" }] },
          {
            id: "contact",
            label: "Contact",
            fields: [
              { key: "Phone1" }, { key: "Cellular" }, { key: "EmailAddress" },
              // The language its portal mail is written in (portal_company.languageCode).
              { key: "LanguageCode", cfl: { dialogConfig: cfl.userLanguages() } },
            ],
          },
          {
            id: "sales",
            label: "Sales",
            fields: [
              { key: "SalesPersonCode", cfl: { dialogConfig: cfl.salesPersons() } },
              { key: "Currency", cfl: { dialogConfig: cfl.currencies() } },
            ],
          },
        ],
      },
      {
        id: "notes",
        label: "Notes",
        fields: [{ key: "Notes", controlType: "textarea" }, { key: "FreeText", controlType: "textarea" }],
      },
      // Who from this BP is on the customer portal (spec §10). No fields: the template draws it.
      { id: "portal", label: "Portal", visible: (d, _edit, isNew) => !isNew && d.CardType !== "cSupplier" },
    ],
    createDefaults: () => ({ CardType: "cCustomer" }),
    templates: {
      sectionTemplates: {
        portal: ({ formData }) => (
          <BpPortalSection cardCode={String(formData.CardCode)} cardName={String(formData.CardName ?? formData.CardCode)} />
        ),
      },
    },
  },
  // The documents' own: the form shows the name on its first frame, not the code then a lookup.
  codeNames: { SalesPersonCode: { entitySet: "SalesPersons", value: "SalesEmployeeCode", label: "SalesEmployeeName" } },
};
