import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, Dialog, IllustratedMessage, Input, Label, List, ListItemStandard,
} from "@ui5/webcomponents-react";
import "@ui5/webcomponents-fiori/dist/illustrations/ErrorScreen.js";
import "@ui5/webcomponents-fiori/dist/illustrations/NoEntries.js";
import { formatDate, formatNumber, parseIsoDate } from "@confire/ui/format/format.ts";
import { orpc } from "../../orpc.ts";
import { useI18n } from "../../i18n.ts";

// Add line on a portal quotation (configure-lines spec §5.8): what the company has ordered before, read live from SAP
// (no retry: a down agent says so at once and costs this dialog only), and the supplier's published products, each a
// line of its item to configure. Search, pick one, set the quantity, Add — a product goes straight to its
// configuration. Submit checks every item again on the server.

export type Picked = { ItemCode: string; ItemDescription: string; Quantity: number };

export function OrderedBeforeDialog({ models, onClose, onAdd, onModel }: {
  /** the published products: their item, configured */
  models: { id: string; name: string; quoteItemCode: string }[];
  onClose: () => void;
  onAdd: (item: Picked) => void;
  onModel: (modelId: string) => void;
}) {
  const i18n = useI18n();
  const t = (k: string, ...a: string[]) => i18n.getText(k, ...a);
  const items = useQuery({ ...orpc.orderedBefore.queryOptions(), retry: false });
  const [search, setSearch] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [qty, setQty] = useState<string | null>(null);
  const q = search.trim().toLowerCase();
  const shown = (items.data ?? []).filter((i) => !q || i.ItemCode.toLowerCase().includes(q) || i.ItemDescription.toLowerCase().includes(q));
  const products = models.filter((m) => !q || m.name.toLowerCase().includes(q) || m.quoteItemCode.toLowerCase().includes(q));
  const picked = items.data?.find((i) => i.ItemCode === code);
  const product = models.find((m) => `model:${m.id}` === code);
  // The last order's quantity until the customer types another.
  const quantity = Number(qty ?? picked?.lastQuantity ?? 1);
  const ok = (!!picked && Number.isFinite(quantity) && quantity > 0) || !!product;
  const add = () => {
    if (product) onModel(product.id);
    else if (ok && picked) onAdd({ ItemCode: picked.ItemCode, ItemDescription: picked.ItemDescription, Quantity: quantity });
  };

  return (
    <Dialog open headerText={t("PORTAL_ADD_ITEM_TITLE")} onClose={onClose} style={{ width: "min(36rem, 95vw)" }}
      footer={<Bar design="Footer"
        startContent={picked ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Label for="ordered-qty" required showColon>{t("PORTAL_QUANTITY")}</Label>
            <Input id="ordered-qty" type="Number" style={{ width: "7rem" }} value={qty ?? String(picked.lastQuantity)}
              valueState={ok ? "None" : "Negative"} valueStateMessage={<div>{t("PORTAL_QUANTITY_POSITIVE")}</div>}
              onInput={(e) => setQty(e.target.value ?? "")} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          </div>
        ) : undefined}
        endContent={<>
          <Button design="Emphasized" disabled={!ok} onClick={add}>{t("PORTAL_ADD")}</Button>
          <Button design="Transparent" onClick={onClose}>{t("PORTAL_CANCEL")}</Button>
        </>} />}>
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        <Input placeholder={t("PORTAL_ADD_ITEM_SEARCH")} value={search} style={{ width: "100%" }}
          accessibleName={t("PORTAL_ADD_ITEM_SEARCH")} onInput={(e) => setSearch(e.target.value ?? "")} />
        {items.isPending ? <BusyIndicator active delay={0} style={{ width: "100%", padding: "2rem 0" }} />
        : items.error ? (
          <IllustratedMessage name="ErrorScreen" design="Dialog" titleText={t("PORTAL_ADD_ITEM_UNREAD")} subtitleText={items.error.message} />
        ) : !items.data.length && !models.length ? (
          <IllustratedMessage name="NoEntries" design="Dialog" titleText={t("PORTAL_ADD_ITEM_NONE")} subtitleText={t("PORTAL_ADD_ITEM_NONE_SUB")} />
        ) : (
          <List selectionMode="Single" accessibleName={t("PORTAL_ADD_ITEM_TITLE")} style={{ maxHeight: "50vh", overflow: "auto" }}
            noDataText={t("PORTAL_ADD_ITEM_NO_MATCH")}
            onSelectionChange={(e) => { setCode((e.detail.selectedItems[0] as HTMLElement | undefined)?.dataset.code ?? null); setQty(null); }}>
            {products.map((m) => (
              <ListItemStandard key={`model:${m.id}`} data-code={`model:${m.id}`} selected={code === `model:${m.id}`}
                description={m.quoteItemCode} additionalText={t("PORTAL_CONFIGURED_PRODUCT")}>
                {m.name}
              </ListItemStandard>
            ))}
            {shown.map((i) => {
              const d = parseIsoDate(i.lastDate);
              return (
                <ListItemStandard key={i.ItemCode} data-code={i.ItemCode} selected={i.ItemCode === code}
                  description={i.ItemCode}
                  additionalText={t("PORTAL_ADD_ITEM_LAST", d ? formatDate(d, "dayMonthYear") : i.lastDate, formatNumber(i.lastQuantity))}>
                  {i.ItemDescription}
                </ListItemStandard>
              );
            })}
          </List>
        )}
      </div>
    </Dialog>
  );
}
