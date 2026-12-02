import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Bar, Button, BusyIndicator, MessageStrip } from "@ui5/webcomponents-react";
import { toast } from "@confire/ui/feedback/toast.ts";
import { withMail } from "@confire/ui/feedback/mailToast.ts";
import { useNotifyClient } from "../../shell/NotifyClient.tsx";
import { useI18n } from "../../i18n.ts";
import { orpc } from "../../orpc.ts";
import { localizedB1Feature } from "../b1/localize.ts";
import { useFieldConstraints } from "@confire/ui/views/metadata.ts";
import { toIsoDay } from "@confire/ui/format/format.ts";
import { ObjectPage } from "@confire/ui/object-page/ObjectPage.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";

// The last step of one configuration — or of several of one customer, merged into one quotation whose
// lines each name their configuration — as the Quotations document it actually is: the declared
// Quotations object page, in create mode, opened on a server-built draft.
//
// The draft — lines, quantities, prices, the dedup key — is recomputed from the persisted project on
// every read (`configs.quoteDraft`); this page shows it and posts the header the salesperson typed
// over it. The lines are locked: they come from the item matrix, which is where the cost sits next
// to the price, and editing them here would leave the document disagreeing with the configuration
// that produced it.
//
// The write still goes through `configs.createQuote`, not the generic `entities.create`: that is the
// only path with the U_CF_Key check-then-create, the status -> quoted transition and the
// quotedValue/quotedCost write.

/** Same day next month, clamped to its last day (Jan 31 → Feb 28, not Mar 3). */
const inAMonth = () => {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + 1, now.getDate());
  if (d.getDate() !== now.getDate()) d.setDate(0);
  return d;
};

const LOCKED = ["DocumentLines"];
/** A client's request is quoted to the client's own business partner (spec §10). */
const LOCKED_REQUEST = ["DocumentLines", "CardCode"];

export function QuoteCreatePage({ configIds }: { configIds: string[] }) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  // A language change replaces the bundle object, so this copy of the quotation form follows it.
  const quotations = useMemo(
    () => localizedB1Feature("Quotations", (key, ...args) => i18n.getText(key, ...args.map(String)))!,
    [i18n],
  );
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const meta = useFieldConstraints("Quotations");
  const draft = useQuery({ ...orpc.configs.quoteDraft.queryOptions({ input: { configIds } }), retry: false });
  // The draft has no dates: today, valid for a month (B1 refuses a quotation without DocDueDate). The
  // browser's day, not the server's UTC one. Memoized: a new object would reset the form.
  const data = useMemo(() => ({ DocDate: toIsoDay(new Date()), DocDueDate: toIsoDay(inAMonth()), ...draft.data?.data }), [draft.data]);
  // One configuration: back to it (a client's request draws its configuration at /configuration; its
  // /configurations/$id is the project page). Several: back to the list they were picked in.
  const one = configIds.length === 1 ? configIds[0]! : null;
  const backToConfig = () => one
    ? navigate({ to: draft.data?.portal ? "/$slug/configurations/$id/configuration" : "/$slug/configurations/$id", params: { id: one } })
    : navigate({ to: "/$slug/configurations" });
  // The lines' only editor: the configuration's items grid.
  const tableActions = {
    lines: () => (
      <Button icon="edit" design="Transparent"
        onClick={backToConfig}>
        {t("CONFIG_EDIT_IN_CONFIG")}
      </Button>
    ),
  };
  const create = useMutation(orpc.configs.createQuote.mutationOptions());
  // Email the quotation to the customer from the workspace's mailbox (document-mail spec §5.3) — an
  // internal configuration's only: a client's request is told by Confire's mail and answered in the portal.
  const notifyClient = useNotifyClient("Quotations");

  if (draft.isPending || meta.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  if (draft.error) return <PageError error={draft.error} />;
  if (meta.error) return <PageError error={meta.error} />;

  const d = draft.data;
  // The quotation a re-quote updates, by the number users know it by (DocEntry if SAP did not say).
  const replacedNum = d.replaces ? String(d.replaces.docNum ?? d.replaces.docEntry) : "";
  if (d.quoted) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "1rem", padding: "1rem" }}>
        <MessageStrip design="Positive" hideCloseButton>
          {t("CONFIG_QUOTE_CREATED", String(d.quoted.docEntry))}
        </MessageStrip>
        <Bar design="Footer" endContent={
          <>
            <Button design="Emphasized" onClick={() => navigate({
              to: "/$slug/b1/$entity/$key",
              params: { entity: "Quotations", key: String(d.quoted!.docEntry) },
            })}>
              {t("CONFIG_OPEN_QUOTE")}
            </Button>
            <Button onClick={backToConfig}>{t("CONFIG_BACK")}</Button>
          </>
        } />
      </div>
    );
  }

  return (
    <ObjectPage
      isNew
      entity="Quotations"
      constraints={meta.data}
      data={data}
      sections={quotations.detail.sections}
      header={{ ...quotations.detail.header, createTitle: d.replaces ? t("CONFIG_UPDATE_QUOTATION", replacedNum) : t("CONFIG_NEW_QUOTATION") }}
      noMessages={quotations.detail.noMessages}
      lockedFields={d.portal ? LOCKED_REQUEST : LOCKED}
      localViews
      createLabel={d.replaces ? t("CONFIG_UPDATE_IN_SAP") : t("CONFIG_CREATE_IN_SAP")}
      createControls={d.portal ? undefined : notifyClient.control}
      // A reopened request re-quotes its quotation (spec §7.3) — said before the post, not after.
      // Several configurations: which ones this quotation carries.
      notice={d.replaces || !one ? (
        <MessageStrip design="Information" hideCloseButton>
          {d.replaces ? t("CONFIG_REPLACES", replacedNum) : t("CONFIG_QUOTE_OF", d.projects.map((p) => p.name).join(", "))}
        </MessageStrip>
      ) : undefined}
      tableActions={tableActions}
      onLeave={backToConfig}
      // A client's request is reached from Requests, a configuration from Configurations.
      breadcrumbs={[
        d.portal ? { text: t("NAV_REQUESTS"), to: "/requests" } : { text: t("NAV_CONFIGS"), to: "/configurations" },
        ...(one ? [{ text: d.projects[0]!.name.trim() || t("CONFIG_NEW"), to: `/configurations/${one}` }] : []),
        ...(one && d.portal ? [{ text: t("CONFIG_CONFIGURATION"), to: `/configurations/${one}/configuration` }] : []),
      ]}
      // The draft carries the commandId it was built from, so the server refuses to post a
      // selection that moved between preview and Create rather than quoting something else.
      onSave={async (header) => {
        const r = await create.mutateAsync({ configIds, commandId: d.commandId, header, notify: d.portal ? undefined : notifyClient.notify });
        for (const id of configIds) {
          void qc.invalidateQueries({ queryKey: orpc.configs.get.queryOptions({ input: { id } }).queryKey });
          void qc.invalidateQueries({ queryKey: orpc.timeline.list.queryOptions({ input: { configId: id } }).queryKey });
        }
        void qc.invalidateQueries({ queryKey: orpc.configs.rows.key() });
        void qc.invalidateQueries({ queryKey: orpc.requests.rows.key() });
        // SAP had closed the quotation since the reopen, so createQuote posted a new one instead —
        // the page promised an update, so say what happened.
        const replaced = d.replaces && r.mode === "created"
          ? t("CONFIG_TOAST_QUOTE_REPLACED", replacedNum, String(r.docNum ?? r.docEntry))
          : null;
        // A request goes back to the request: its status and timeline are what moved.
        if (d.portal) {
          toast(replaced ?? (r.mode === "updated" ? t("CONFIG_TOAST_QUOTE_UPDATED") : t("CONFIG_TOAST_QUOTE_SENT")));
          void navigate({ to: "/$slug/configurations/$id", params: { id: one! } });
          return;
        }
        // SAP answers the POST with the whole document, which is exactly what entities.one reads —
        // so seed it and the quotation opens without a second Service Layer round trip. Absent when
        // the dedup UDF found the document instead of creating it; then the page reads it itself.
        if (replaced) toast(withMail(replaced, r.mail, t));
        else if (r.mail) toast(withMail(t("CONFIG_TOAST_QUOTE_CREATED", String(r.docNum ?? r.docEntry)), r.mail, t));
        if (r.row) {
          qc.setQueryData(
            orpc.entities.one.queryOptions({ input: { entity: "Quotations", key: r.docEntry } }).queryKey,
            { row: r.row, etag: r.etag },
          );
        }
        void navigate({ to: "/$slug/b1/$entity/$key", params: { entity: "Quotations", key: String(r.docEntry) } });
      }}
    />
  );
}
