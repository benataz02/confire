import type { ListQuery, ValueState } from "@confire/ui/types.ts";
import { stepLabel, type StepView } from "@confire/ui/timeline/stepView.ts";
import { DOCUMENT_STATUS, documentStatusText, statusState } from "@confire/ui/format/documentStatus.ts";
import { formatDate } from "@confire/ui/format/format.ts";
import { money } from "@confire/ui/format/money.ts";
import { entityPath } from "@confire/ui/shell/navigation.ts";
import { quotationName, requestName } from "../../docs/quotations/name.ts";

// A tool's output as card rows (pure; every label through `t`). The rows are the server's: a card
// draws them, it never asks the model for them.

/** A route under `/$slug`, with the list's URL filters. */
export type CardLink = { to: string; search?: Record<string, string>; hash?: string };
type CardRow = {
  id: string; title: string; description?: string; info?: string; infoState?: ValueState; icon?: string; link?: CardLink;
};
export type ListCardData = { items: CardRow[]; total: number; openAll: CardLink | null };

type T = (key: string, ...a: Array<string | number>) => string;
type Page<R> = { rows: R[]; total?: number | null; nextSkip?: number };

const join = (...xs: (string | null | undefined)[]) => xs.filter((x) => x).join(" · ");

/** quotations.rows' rows (quotations_rows): a SAP quotation, opened by its DocEntry. Its step when Confire has a side
 *  of it, else its total. */
type QuotationRow = { DocNum?: unknown; DocDate?: unknown; [field: string]: unknown; stepView?: StepView | null };
export function quotationItems(out: Page<QuotationRow>, t: T): ListCardData {
  return {
    items: out.rows.map((r, i) => ({
      id: String(r.Key ?? i), title: quotationName((k, ...a) => t(k, ...a), r),
      description: join(r.CardName as string | null, r.NumAtCard as string | null),
      ...(r.stepView ? { info: stepLabel(r.stepView, t), infoState: r.stepView.state }
        : typeof r.DocTotal === "number" ? { info: money(r.DocTotal, r.DocCurrency ? String(r.DocCurrency) : undefined) } : {}),
      link: { to: `/Quotations/${String(r.DocEntry)}` },
    })),
    total: out.total ?? out.rows.length,
    openAll: null,
  };
}

/** requests.rows' rows (requests_rows): a customer's request, opened on its page, with its status. */
type RequestRow = { Key: string; DocDate?: string | null; CardName?: string | null; NumAtCard?: string | null; stepView: StepView };
export function requestItems(out: Page<RequestRow>, t: T): ListCardData {
  return {
    items: out.rows.map((r) => ({
      id: r.Key, title: requestName((k, ...a) => t(k, ...a), r), description: join(r.CardName, r.NumAtCard),
      info: stepLabel(r.stepView, t), infoState: r.stepView.state, link: { to: `/Requests/${r.Key}` },
    })),
    total: out.total ?? out.rows.length,
    openAll: null,
  };
}

const date = (v: unknown) => formatDate(typeof v === "string" || v instanceof Date ? v : null);

/** SAP rows. A link only where `canOpen` says the reader may open the page. */
export function documentItems(entity: string, out: Page<Record<string, unknown>>, canOpen: (route: string) => boolean, t: T): ListCardData {
  const route = `/${entity}`;
  const may = canOpen(route);
  const items = out.rows.map((r, i): CardRow => {
    if (entity === "BusinessPartners") {
      const code = String(r.CardCode ?? "");
      return { id: code || String(i), title: String(r.CardName ?? code), description: code, ...(may && code ? { link: { to: entityPath(route, code) } } : {}) };
    }
    const status = String(r.DocumentStatus ?? "");
    return {
      id: String(r.DocEntry ?? i),
      title: String(r.DocNum ?? r.DocEntry ?? ""),
      description: join(String(r.CardName ?? ""), date(r.DocDate)),
      info: typeof r.DocTotal === "number" ? money(r.DocTotal, r.DocCurrency ? String(r.DocCurrency) : undefined) : undefined,
      infoState: statusState(status),
      ...(may && r.DocEntry !== undefined ? { link: { to: entityPath(route, r.DocEntry) } } : {}),
    };
  });
  return { items, total: out.total ?? out.rows.length, openAll: null };
}

/** A document's status as its card says it. */
export const documentStatus = (code: unknown, t: T) =>
  documentStatusText(String(code ?? ""), DOCUMENT_STATUS?.[String(code ?? "")]?.text, t);

/**
 * The list behind a card, with what of the tool's query its URL can carry: each `eq`/`in` as
 * `field=a,b` and the search, the format the list's `decodeFilters` reads.
 * ponytail: eq/in/search only; ranges when a card needs them.
 */
export function openAllOf(route: string, query: Pick<ListQuery, "filter"> & { search?: string } & Partial<ListQuery>): CardLink {
  const search: Record<string, string> = {};
  for (const f of query.filter) {
    if (f.op !== "eq" && f.op !== "in") continue;
    search[f.field] = (Array.isArray(f.value) ? f.value : [f.value]).map(String).join(",");
  }
  if (query.search?.trim()) search.search = query.search.trim();
  return { to: route, search };
}
