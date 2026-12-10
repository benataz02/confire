import { ago } from "../format/format.ts";
import type { NotificationItem } from "./api.ts";

// A bell row's words about its quotation, pure (Notifications.tsx draws them). `t` reads the @confire/ui bundle.

type T = (key: string) => string;

/** What a row is about, by its quotation: "Quotation 1234", or before it has one "Request PO-8812" (the
 *  customer's NumAtCard) or "Request". Null for a row about no quotation (a license, a failed document mail). */
export function quotationOf(n: Pick<NotificationItem, "params">, t: T): string | null {
  if (!("quotationNum" in n.params)) return null;
  const { quotationNum: num, reference } = n.params;
  return num != null ? `${t("UI_DOC_QUOTATION")} ${num}` : reference ? `${t("UI_NOTIF_REQUEST")} ${reference}` : t("UI_NOTIF_REQUEST");
}

/** The row's footnotes: its quotation, the customer for staff, and when. A customer's own company is no news
 *  to it, so a `quotation.client.*` row (the customer's) names none: the server's catalog gives every
 *  customer-audience type that prefix (notifications.ts NOTIFICATION_TYPES, notify.ts `client`). */
export function footnotesOf(n: NotificationItem, t: T): string[] {
  const company = n.type.startsWith("quotation.client.") ? null : n.params.companyName ?? n.params.cardCode ?? null;
  return [quotationOf(n, t), company == null || company === "" ? null : String(company), ago(n.createdAt)]
    .filter((x): x is string => !!x);
}
