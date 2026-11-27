import type { EntityFeature } from "@confire/ui/types.ts";

// Beas reclamations, declared — read-only (no profile on the server; entities.* reads them on the Beas
// transport, BEAS_ENTITIES). Beas' $metadata carries no labels: they are the catalog's
// (`SAP_FIELD_<name>`, @confire/ui parts/sap.*). Its `$filter` takes no date literal, so no date is a
// filter field. `status`/`type` show Beas' numbers: open is `finishDate` empty (doc-chain.ts), not a status.

export const reclamations: EntityFeature = {
  entity: "Reclamation",
  label: "Reclamations",
  icon: "quality-issue",
  keyField: "id",
  list: {
    tableId: "beas:Reclamation",
    title: "Reclamations",
    columns: [
      { key: "documentNo", width: 110 },
      { key: "reclamationDate", width: 120 },
      { key: "cardCode", width: 140, groupable: true, linkConfig: { route: "/b1/BusinessPartners" } },
      { key: "cardName", groupable: true },
      { key: "itemCode", width: 160, linkConfig: { route: "/b1/Items" } },
      { key: "itemName" },
      { key: "statusInfo" },
      { key: "reclamationQuantity", width: 120 },
      { key: "repairId", width: 140, groupable: true },
      { key: "finishDate", width: 120 },
      { key: "baseDocNum", width: 120, hidden: true },
      { key: "customerOrderNo", hidden: true },
      { key: "status", width: 90, hidden: true },
      { key: "type", width: 90, hidden: true },
    ],
    filterFields: [
      { key: "documentNo", exact: true },
      { key: "cardCode" },
      { key: "cardName" },
      { key: "itemCode" },
      { key: "repairId" },
    ],
    systemViews: [{ key: "default", name: "Standard", isDefault: true, state: { sortBy: [{ field: "id", direction: "desc" }] } }],
  },
  detail: {
    header: {
      titleField: "documentNo",
      subtitleFields: ["cardName", "statusInfo"],
      createTitle: "",
      facets: [
        { field: "reclamationDate", type: "date" },
        { field: "finishDate", type: "date" },
        { field: "reclamationQuantity", type: "numeric" },
      ],
    },
    sections: [
      {
        id: "general",
        label: "General",
        groups: [
          {
            id: "customer",
            label: "Customer",
            fields: [
              { key: "cardCode", link: { route: "/b1/BusinessPartners" } }, { key: "cardName" },
              { key: "customerOrderNo" }, { key: "baseDocNum" },
            ],
          },
          {
            id: "item",
            label: "Item",
            fields: [
              { key: "itemCode", link: { route: "/b1/Items" } }, { key: "itemName" },
              { key: "orderQuantity" }, { key: "reclamationQuantity" },
            ],
          },
          {
            id: "dates",
            label: "Dates",
            fields: [
              { key: "reclamationDate" }, { key: "finishDate" }, { key: "repairId" },
              { key: "status" }, { key: "type" }, { key: "createUser" },
            ],
          },
        ],
      },
      { id: "notes", label: "Notes", fields: [{ key: "statusInfo" }, { key: "reclamationInfo", controlType: "textarea" }] },
    ],
  },
};
