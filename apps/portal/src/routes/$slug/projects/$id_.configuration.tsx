import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, Form, FormGroup, FormItem, Input, Label, MessageStrip, ObjectPage, ObjectPageSection,
  ObjectPageTitle, Table, TableCell, TableHeaderCell, TableHeaderRow, TableRow, Text, Title, Toolbar, ToolbarButton,
  ToolbarItem,
} from "@ui5/webcomponents-react";
import { BatchField, configuratorSections, ConsistencyStatus } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { GENERAL_SECTION } from "@confire/ui/configurator/formHelpers.ts";
import { overlayForm, usePatchQueue, type InputPatch } from "@confire/ui/configurator/patch.ts";
import { StepTag } from "@confire/ui/timeline/StepTag.tsx";
import { stepInfo } from "@confire/db/lifecycle";
import { confirm } from "@confire/ui/feedback/confirm.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { formatLocale, parseIsoDate } from "@confire/ui/format/format.ts";
import { PageBreadcrumbs } from "@confire/ui/shell/PageBreadcrumbs.tsx";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { PageMessages, useRefusals, type PageMessage } from "@confire/ui/feedback/PageMessages.tsx";
import { PageError } from "@confire/ui/object-page/ObjectPageSkeleton.tsx";
import { money } from "@confire/ui/format/money.ts";
import { client, meQuery, orpc, type Me } from "../../../orpc.ts";
import { useI18n } from "../../../i18n.ts";

// A project's configuration (spec §9; client-project-page spec, "The configuration page"): the form and
// its prices — the timeline and the decisions on it are the project page's ($id.tsx). The engine runs on the server
// (§7.1) — this page holds no model, no lookups and no formula, only the projection `get` and
// `calculate` return. One commit is one call, sent at once and queued behind the one in flight like
// the internal page; the response IS the new state, so the cache is set from it rather than
// refetched. A complete project is calculated by the read itself — nothing here asks for it.

export const Route = createFileRoute("/$slug/projects/$id_/configuration")({
  // Warms the query the page reads (same key), so a hover's preload has the project ready by the click.
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(orpc.projects.get.queryOptions({ input: { id: params.id } })),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  return <ProjectPage key={id} id={id} />;
}

type Payload = Awaited<ReturnType<typeof client.projects.get>>;

const NONE: never[] = [];

function ProjectPage({ id }: { id: string }) {
  const i18n = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate({ from: "/$slug" });
  const me = useQuery(meQuery).data as Me & { company: NonNullable<Me["company"]> };
  const buyer = me.company.role !== "viewer";
  const currency = me.currency ?? undefined;
  const supplier = me.tenant.name;

  const getKey = orpc.projects.get.queryOptions({ input: { id } }).queryKey;
  const q = useQuery(orpc.projects.get.queryOptions({ input: { id } }));
  const timelineKey = orpc.timeline.list.queryOptions({ input: { configId: id } }).queryKey;
  const quotation = useQuery({
    ...orpc.projects.quotation.queryOptions({ input: { id } }),
    enabled: q.data?.prices.kind === "quotation", retry: false,
  });

  const setPayload = (p: Payload) => qc.setQueryData(getKey, p);
  const queue = usePatchQueue<Payload>(
    (op) => client.projects.calculate({ id, ...("patch" in op ? op.patch : {}) }),
    { answer: setPayload, refused: () => void qc.invalidateQueries({ queryKey: getKey }) },
  );
  // A move: the list and the timeline moved with it.
  const moved = (msg: string) => (p: Payload) => {
    setPayload(p);
    void qc.invalidateQueries({ queryKey: orpc.projects.rows.key() });
    void qc.invalidateQueries({ queryKey: timelineKey });
    toast(msg);
  };
  // Sent: Withdraw and the conversation are the project page's, so the client goes there.
  const sent = (msg: string) => (p: Payload) => {
    moved(msg)(p);
    void navigate({ to: "/$slug/projects/$id", params: { id } });
  };
  // Submit and resubmit are the client's forward move out of its own step (projects.move, which gates it).
  const submit = useMutation(orpc.projects.move.mutationOptions());
  const rename = useMutation(orpc.projects.update.mutationOptions({ onSuccess: setPayload }));
  const remove = useMutation(orpc.projects.remove.mutationOptions({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: orpc.projects.rows.key() });
      toast(i18n.getText("PORTAL_TOAST_DELETED"));
      void navigate({ to: "/$slug/projects" });
    },
  }));
  const acting = submit.isPending || remove.isPending;

  const p = q.data;
  // What opens the messages by itself: an edit the server refused, a calculation that failed.
  const refused = useRefusals(queue.error?.refused ? queue.error : null, p?.calcError ? `calc:${p.calcError}` : null);
  // The page's root: what a message's jump scrolls.
  const [page, setPage] = useState<HTMLElement | null>(null);
  const editable = buyer && !!p?.canEdit;
  // What the user entered and the server has not answered yet, over the last answer: an echo of
  // input. Visibility, defaults, options and prices catch up when the answer lands.
  const pending = queue.pending;
  const batches = pending?.batches ?? p?.project.batches ?? NONE;
  const tables = pending?.tables ? { ...p?.project.tables, ...pending.tables } : p?.project.tables ?? {};
  const edit = (patch: InputPatch) => queue.commit(patch);

  if (q.isPending) return <BusyIndicator active delay={0} style={{ width: "100%", marginTop: "4rem" }} />;
  if (q.error) return <PageError error={q.error} />;
  if (!p) return null;

  const form = overlayForm(p.form, pending);
  const calculating = queue.sending;
  const gaps = p.missing.map((m) => m.message);
  const ready = gaps.length === 0 && !p.form.conflicts.length && !p.calcError && p.project.calculatedAt !== null;
  const error = queue.error?.error ?? submit.error ?? rename.error ?? remove.error;

  // Everything the project has to say about itself, as one list behind the title's messages button:
  // what the calculation waits on, the rules the inputs break, and whatever a call ran into.
  const general = { group: i18n.getText("PORTAL_GENERAL"), section: GENERAL_SECTION };
  const messages: PageMessage[] = [
    ...(error ? [{
      id: "error", type: "Negative" as const, detail: error.message, ...general,
      text: i18n.getText(!queue.error ? "PORTAL_CHANGE_FAILED" : queue.error.refused ? "PORTAL_CHANGE_REFUSED" : "PORTAL_CHANGE_UNSENT"),
    }] : []),
    ...(p.calcError ? [{ id: "calc", type: "Negative" as const, text: i18n.getText("PORTAL_CALC_FAILED"), detail: p.calcError, ...general }] : []),
    // A conflict's jump goes to the first of its parameters actually drawn (`data-param`).
    ...form.conflicts.map((c, i) => {
      const key = c.params.find((k) => form.fields[k]?.visible);
      return { id: `conflict:${i}`, type: "Negative" as const, text: c.message, ...general, anchor: key ? `[data-param="${key}"]` : undefined };
    }),
    // What the calculation and the submit wait on. Critical: nothing is wrong yet.
    ...p.missing.map((m, i) => ({
      id: `missing:${i}`, type: "Critical" as const, text: m.message, ...general, anchor: m.key ? `[data-param="${m.key}"]` : undefined,
    })),
  ];
  // Focus first: focus entering the content sets the page's scroll padding (the sticky title and
  // anchor bar), so the section lands below them rather than under.
  const goSection = (section: string) => {
    const el = page?.querySelector<HTMLElement>(`[id="ObjectPageSection-${section}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  };

  // Where it stands, in a line (lifecycle spec 2026-11-29): whose move it is, and on a request back from a
  // declined quote, that the supplier is revising it.
  const reviewer = p.project.assigneeName ?? supplier;
  const cur = stepInfo(p.lifecycle, p.project.step);
  const pastQuote = !!cur && !cur.fixed && cur.index > p.lifecycle.steps.findIndex((x) => x.key === "quoted");
  const declinedQuote = p.prices.kind === "quotation" && p.prices.declined;
  const note = (() => {
    switch (p.journey.next) {
      case "changes": return i18n.getText("PORTAL_NOTE_RETURNED", supplier);
      case "answer": return i18n.getText("PORTAL_NOTE_QUOTED");
      case "lost": return i18n.getText("PORTAL_NOTE_DECLINED", supplier);
      case "review":
        if (pastQuote) return i18n.getText("PORTAL_NOTE_QUOTED_ACCEPTED", supplier);
        if (cur?.editable === false) return i18n.getText("PORTAL_NOTE_SUBMITTED", supplier);
        return i18n.getText(declinedQuote ? "PORTAL_NOTE_IN_REVIEW_DECLINED" : "PORTAL_NOTE_IN_REVIEW", reviewer);
      // A draft says nothing; past the quote, SAP's steps: the journey and the timeline say it.
      default: return null;
    }
  })();
  const handOver = editable ? p.moves.find((m) => m.kind === "forward") : undefined;

  // Finalizing actions live in the footer (Fiori), one Emphasized at most.
  const footer = (() => {
    if (!buyer) return null;
    if (handOver) {
      const resend = p.journey.next === "changes";
      return (
        <Bar design="FloatingFooter"
          startContent={
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
              <ConsistencyStatus form={form} />
              {calculating ? <BusyIndicator active delay={0} size="S" /> : null}
            </div>
          }
          endContent={
            <Button design="Emphasized" disabled={!ready || queue.busy || acting}
              tooltip={ready ? undefined : i18n.getText("PORTAL_COMPLETE_FIRST", [...gaps, ...(p.form.conflicts.length ? [i18n.getText("PORTAL_GAP_CONFLICTS")] : [])].join(", ") || i18n.getText("PORTAL_CALCULATING"))}
              onClick={() => submit.mutate({ id, to: handOver.to },
                { onSuccess: sent(i18n.getText(resend ? "PORTAL_TOAST_RESUBMITTED" : "PORTAL_TOAST_SUBMITTED", supplier)) })}>
              {resend ? i18n.getText("PORTAL_RESUBMIT") : i18n.getText("PORTAL_SUBMIT")}
            </Button>
          } />
      );
    }
    return null;
  })();

  const pricesShown = p.prices.kind !== "request";

  return (
    // One scrolling page, like the staff side's: General, the model's sections, then prices.
    <ObjectPage hidePinButton ref={setPage}
      titleArea={
        <ObjectPageTitle header={<Title>{p.project.name}</Title>} subHeader={<Text>{p.model.name}</Text>}
          breadcrumbs={<PageBreadcrumbs current={i18n.getText("PORTAL_CONFIGURATION")}
            items={[{ text: i18n.getText("PORTAL_PROJECTS"), to: "/projects" }, { text: p.project.name, to: `/projects/${id}` }]} />}
          actionsBar={
            <Toolbar design="Transparent">
              <ToolbarItem overflowPriority="NeverOverflow">
                <PageMessages messages={messages} openOn={refused} onSection={goSection} />
              </ToolbarItem>
              {/* An edit that never reached the server is kept; this sends it again. */}
              {queue.error && !queue.error.refused ? (
                <ToolbarButton icon="refresh" design="Transparent" text={i18n.getText("PORTAL_RETRY")} onClick={queue.retry} />
              ) : null}
              {/* Only the client's own private draft (the server's rule too). */}
              {buyer && p.journey.next === "finish" ? (
                <ToolbarButton icon="delete" design="Transparent" text={i18n.getText("PORTAL_DELETE")} disabled={acting}
                  onClick={async () => {
                    if (await confirm({ title: i18n.getText("PORTAL_DELETE_PROJECT"), message: i18n.getText("PORTAL_DELETE_PROJECT_MESSAGE", p.project.name), actionText: i18n.getText("PORTAL_DELETE"), destructive: true }))
                      remove.mutate({ id });
                  }} />
              ) : null}
            </Toolbar>
          }>
          <StepTag step={p.stepView} style={{ alignSelf: "center" }} />
        </ObjectPageTitle>
      }
      footerArea={footer ?? undefined}>
      {/* One flat array: ObjectPage reads sections (or booleans) off its children, one level deep. */}
      {[
        <ObjectPageSection key={GENERAL_SECTION} id={GENERAL_SECTION} titleText={i18n.getText("PORTAL_GENERAL")}>
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            {note ? <MessageStrip design="Information" hideCloseButton>{note}</MessageStrip> : null}
            <Form accessibleName={i18n.getText("PORTAL_GENERAL")} layout={FORM_LAYOUT}
              accessibleMode={editable ? "Edit" : "Display"} itemSpacing={editable ? "Normal" : "Large"}>
              <FormGroup>
                <FormItem labelContent={<Label showColon for={editable ? "project-name" : undefined} required>{i18n.getText("PORTAL_NAME")}</Label>}>
                  {editable ? (
                    <Input id="project-name" value={p.project.name} style={{ width: "100%" }} maxlength={200} disabled={rename.isPending}
                      onChange={(e) => {
                        const v = (e.target.value ?? "").trim();
                        if (v && v !== p.project.name) rename.mutate({ id, name: v });
                      }} />
                  ) : <Text>{p.project.name}</Text>}
                </FormItem>
                <FormItem labelContent={<Label showColon>{i18n.getText("PORTAL_PRODUCT")}</Label>}>
                  <Text>{p.model.name}</Text>
                </FormItem>
                <BatchField batches={batches} onChange={editable ? (next) => edit({ batches: next }) : undefined} />
              </FormGroup>
            </Form>
          </div>
        </ObjectPageSection>,
        ...configuratorSections({
          model: p.model.definition, form, tables: p.lookups.tables,
          readOnly: !editable, querySource: { modelId: p.project.modelId },
          onChange: (key, v) => edit(v === undefined ? { unset: [key] } : { set: { [key]: v } }),
          rows: tables, onRowsChange: editable ? (key, rows) => edit({ tables: { [key]: rows } }) : undefined,
          batches,
        }),
        pricesShown && (
          <ObjectPageSection key="prices" id="prices" titleText={i18n.getText("PORTAL_PRICES")}>
            <Prices prices={p.prices} quotation={quotation.data ?? null} quotationError={quotation.error as Error | null}
              quotationLoading={quotation.isPending && quotation.fetchStatus !== "idle"} currency={currency} supplier={supplier} />
          </ObjectPageSection>
        ),
      ]}
    </ObjectPage>
  );
}

type Quotation = NonNullable<Awaited<ReturnType<typeof client.projects.quotation>>>;

/** §7.2: the quotation once there is one; before that the indicative figures — live while the
 *  client edits, frozen at submission. Only these numbers ever reach the page. */
function Prices({ prices, quotation, quotationError, quotationLoading, currency, supplier }: {
  prices: Payload["prices"];
  quotation: Quotation | null;
  quotationError: Error | null;
  quotationLoading: boolean;
  currency?: string;
  supplier: string;
}) {
  const i18n = useI18n();
  const priced = (amount: string, from: boolean) => (from ? i18n.getText("PORTAL_PRICE_FROM", amount) : amount);
  if (prices.kind === "quotation") {
    if (quotationLoading) return <BusyIndicator active delay={0} />;
    if (quotationError) return <MessageStrip design="Critical" hideCloseButton>{i18n.getText("PORTAL_QUOTE_UNAVAILABLE", quotationError.message)}</MessageStrip>;
    if (!quotation) return null;
    const cur = quotation.currency || currency;
    const when = parseIsoDate(quotation.docDate)?.toLocaleDateString(formatLocale()) ?? "";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "60rem" }}>
        {prices.declined ? (
          <MessageStrip design="Critical" hideCloseButton>{i18n.getText("PORTAL_QUOTE_DECLINED_AGAIN", supplier)}</MessageStrip>
        ) : null}
        <Text>
          {/* Joined here: a .properties value loses its leading space (PORTAL_QUOTE_VALID's " · "). */}
          {[i18n.getText("PORTAL_QUOTE_OF", String(quotation.docNum), when),
            quotation.validUntil && i18n.getText("PORTAL_QUOTE_VALID", parseIsoDate(quotation.validUntil)?.toLocaleDateString(formatLocale()) ?? "")].filter(Boolean).join(" ")}
        </Text>
        <Table headerRow={
          <TableHeaderRow>
            <TableHeaderCell>{i18n.getText("PORTAL_ITEM")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_QUANTITY")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_UNIT_PRICE")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_TOTAL")}</TableHeaderCell>
          </TableHeaderRow>
        }>
          {quotation.lines.map((l, i) => (
            <TableRow key={i}>
              <TableCell><Text>{l.description}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{l.quantity.toLocaleString(formatLocale())}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{money(l.unitPrice, cur)}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{money(l.lineTotal, cur)}</Text></TableCell>
            </TableRow>
          ))}
        </Table>
        <Text style={{ alignSelf: "flex-end", fontWeight: "bold" }}>
          {quotation.vatSum
            ? i18n.getText("PORTAL_TOTAL_TAX", money(quotation.docTotal, cur), money(quotation.vatSum, cur))
            : i18n.getText("PORTAL_TOTAL_AMOUNT", money(quotation.docTotal, cur))}
        </Text>
      </div>
    );
  }
  if (prices.kind === "request") return null;
  const label = prices.kind === "live"
    ? i18n.getText("PORTAL_PRICE_LIVE")
    : i18n.getText("PORTAL_PRICE_FROZEN", new Date(prices.at).toLocaleDateString(formatLocale()));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "40rem" }}>
      <MessageStrip design="Information" hideCloseButton>{label}</MessageStrip>
      {prices.rows.length ? (
        <Table headerRow={
          <TableHeaderRow>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_QUANTITY")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_UNIT_PRICE")}</TableHeaderCell>
            <TableHeaderCell horizontalAlign="End">{i18n.getText("PORTAL_TOTAL")}</TableHeaderCell>
          </TableHeaderRow>
        }>
          {prices.rows.map((r) => (
            <TableRow key={r.batchQty}>
              <TableCell horizontalAlign="End"><Text>{r.batchQty.toLocaleString(formatLocale())}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{priced(money(r.unitPrice, currency), r.from)}</Text></TableCell>
              <TableCell horizontalAlign="End"><Text>{priced(money(r.total, currency), r.from)}</Text></TableCell>
            </TableRow>
          ))}
        </Table>
      ) : (
        <Text style={{ color: "var(--sapContent_LabelColor)" }}>{i18n.getText("PORTAL_PRICE_PENDING")}</Text>
      )}
    </div>
  );
}
