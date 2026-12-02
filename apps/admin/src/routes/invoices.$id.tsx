import { useEffect, useState } from "react";
import { createFileRoute, Link as RouterLink, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, BusyIndicator, Button, DatePicker, Dialog, FlexBox, Form, FormGroup, FormItem, Label, Link, MessageStrip, ObjectPage,
  ObjectPageSection, ObjectPageTitle, ObjectStatus, Option, Select, Text, Title, Toolbar,
} from "@ui5/webcomponents-react";
import { EditGrid } from "@confire/ui/list-report/EditGrid.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { ListColumn, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../orpc.ts";
import { eur, numberOf, statusOf, tbaiOf, today } from "../features/billing/billing.ts";
import { usePdfPreview } from "../features/billing/PdfPreview.tsx";

// One invoice (spec §5.5): a draft is edited here and issued; an issued one shows Gipuzkoa's answer —
// warnings prominently, since they must be fixed before the next — and what can follow: resend a file
// Gipuzkoa never got, re-issue a rejected one after fixing its cause, mail it, mark it paid, correct
// or annul it. The PDF and the signed XML are plain links on the admin listener.

export const Route = createFileRoute("/invoices/$id")({ component: InvoicePage });

const VAT = [21, 10, 5, 4].map((r) => ({ value: r, label: `${r} %` }));
// metaEditable: a local grid owns its lines (no SAP metadata to say so).
const LINE_COLUMNS: ListColumn[] = [
  { key: "description", label: "Description", type: "string", required: true, metaEditable: true, maxLength: 250 },
  { key: "quantity", label: "Quantity", type: "number", width: 110, required: true, metaEditable: true },
  { key: "unitPrice", label: "Unit price (EUR)", type: "number", width: 150, required: true, metaEditable: true },
  { key: "vatRate", label: "VAT", type: "enum", options: VAT, width: 110, required: true, metaEditable: true },
];
/** What the server's line rule refuses, said before a save: a description, a non-zero quantity, a price. */
const lineProblem = (rows: Row[]) =>
  !rows.length ? "Add at least one line."
  : rows.some((l) => !String(l.description ?? "").trim()) ? "Every line needs a description."
  : rows.some((l) => !Number(l.quantity) || !Number.isFinite(Number(l.quantity))) ? "Every line needs a quantity other than 0."
  : rows.some((l) => l.unitPrice === null || l.unitPrice === "" || !Number.isFinite(Number(l.unitPrice))) ? "Every line needs a unit price."
  : null;
const REASONS = { R1: "R1 — Error in law; Art. 80 One, Two, Six LIVA", R2: "R2 — Art. 80 Three (insolvency)", R3: "R3 — Art. 80 Four (bad debts)", R4: "R4 — Other causes", R5: "R5 — Simplified invoices" };
/** Warnings that mean our own TicketBAI implementation is wrong (signature, chaining, licence). */
const OURS = new Set(["008", "010", "012"]);

type Invoice = Awaited<ReturnType<typeof client.invoices.get>>;

function InvoicePage() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery(orpc.invoices.get.queryOptions({ input: { id } }));
  const inv = q.data;
  const editable = !!inv && (inv.status === "draft" || inv.tbaiStatus === "rejected");
  const [lines, setLines] = useState<Row[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [code, setCode] = useState<keyof typeof REASONS>("R1");
  const [dirty, setDirty] = useState(false);
  const [paidAt, setPaidAt] = useState(today());
  const [annulling, setAnnulling] = useState(false);
  const preview = usePdfPreview();
  // The editor starts from what is stored, again after every save the server answers.
  useEffect(() => {
    if (!inv) return;
    setLines(inv.lines.map((l) => ({ ...l, unitPrice: l.unitPrice / 100 })));
    setDueDate(inv.dueDate);
    setCode(inv.correctiveCode ?? "R1");
    setDirty(false);
  }, [inv]);

  const done = (next: Invoice, message?: string) => {
    qc.setQueryData(orpc.invoices.get.queryKey({ input: { id } }), next);
    void qc.invalidateQueries({ queryKey: orpc.invoices.list.key() });
    void qc.invalidateQueries({ queryKey: orpc.workspaces.key() });
    if (message) toast(message);
  };
  const save = () => client.invoices.update({
    id, dueDate, ...(inv?.kind === "corrective" ? { correctiveCode: code } : {}),
    lines: lines.map((l) => ({
      description: String(l.description ?? ""), quantity: Number(l.quantity), unitPrice: Math.round(Number(l.unitPrice) * 100), vatRate: Number(l.vatRate) as 21 | 10 | 5 | 4,
    })),
  });
  const act = useMutation({
    mutationFn: async (what: "save" | "issue" | "reissue" | "resend" | "mail" | "paid" | "unpaid" | "annul") => {
      if ((what === "issue" || what === "reissue") && dirty) await save();
      switch (what) {
        case "save": return save();
        case "issue": return client.invoices.issue({ id });
        case "reissue": return client.invoices.reissue({ id });
        case "resend": return client.invoices.resend({ id });
        case "mail": return client.invoices.mail({ id });
        case "paid": return client.invoices.markPaid({ id, paidAt });
        case "unpaid": return client.invoices.markPaid({ id, paidAt: null });
        case "annul": return client.invoices.annul({ id });
      }
    },
    onSuccess: (next, what) => done(next, { save: "Saved", issue: undefined, reissue: undefined, resend: undefined, mail: next.mailError ? undefined : "Mailed", paid: "Marked paid", unpaid: "Marked unpaid", annul: undefined }[what]),
  });
  const remove = useMutation({
    mutationFn: () => client.invoices.remove({ id }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: orpc.invoices.list.key() }); void navigate({ to: "/workspaces/$id", params: { id: inv!.tenantId } }); },
  });
  const corrective = useMutation({
    mutationFn: () => client.invoices.corrective({ id }),
    onSuccess: ({ id: next }) => void navigate({ to: "/invoices/$id", params: { id: next } }),
  });

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (!inv) return <BusyIndicator active style={{ width: "100%", marginTop: "3rem" }} />;

  const busy = act.isPending || remove.isPending || corrective.isPending;
  // Received: the stored PDF. Before: a preview the server draws now (BORRADOR / SIN RECIBIR, no QR) — of
  // what is saved, so unsaved edits are saved first.
  const previewNow = async () => {
    if (editable && dirty) done(await save());
    preview.open(inv.id, inv.hasPdf ? `Factura ${numberOf(inv)}` : inv.number === null ? "Factura (borrador) — vista previa" : `Factura ${numberOf(inv)} — vista previa`);
  };
  const showPreview = inv.lines.length || lines.length ? (
    <Button design="Transparent" icon="show" loading={preview.busy} loadingDelay={0} disabled={busy || (editable && !!lineProblem(lines))}
      onClick={() => void previewNow().catch(() => undefined)}>Preview PDF</Button>
  ) : null;
  const problem = editable ? lineProblem(lines) : null;
  const status = statusOf(inv), tbai = tbaiOf(inv);
  const error = act.error ?? remove.error ?? corrective.error;
  const received = inv.tbaiStatus === "received";
  const actions = (
    <Toolbar design="Transparent">
      {editable ? <Button design="Transparent" disabled={busy || !dirty || (!!problem && lines.length > 0)} onClick={() => act.mutate("save")}>Save</Button> : null}
      {inv.status === "draft" ? <Button design="Emphasized" disabled={busy || !!problem} tooltip={problem ?? undefined} onClick={() => act.mutate("issue")}>Issue</Button> : null}
      {inv.status === "draft" ? <Button design="Transparent" disabled={busy} onClick={() => remove.mutate()}>Delete draft</Button> : null}
      {inv.tbaiStatus === "rejected" ? <Button design="Emphasized" disabled={busy || !!problem} onClick={() => act.mutate("reissue")}>Re-issue</Button> : null}
      {inv.tbaiStatus === "pending" ? <Button design="Emphasized" disabled={busy} onClick={() => act.mutate("resend")}>Resend to Gipuzkoa</Button> : null}
      {received ? <Button design="Transparent" icon="email" disabled={busy} onClick={() => act.mutate("mail")}>{inv.mailedAt ? "Send again" : "Send"}</Button> : null}
      {received && ["open", "paid"].includes(inv.status) ? <Button design="Transparent" disabled={busy} onClick={() => corrective.mutate()}>Corrective invoice</Button> : null}
      {received && inv.status === "open" ? <Button design="Transparent" disabled={busy} onClick={() => setAnnulling(true)}>Annul</Button> : null}
    </Toolbar>
  );

  return (
    <>
    <ObjectPage hidePinButton
      titleArea={<ObjectPageTitle
        header={<Title>{inv.kind === "corrective" ? "Corrective " : ""}{numberOf(inv)}</Title>}
        subHeader={<FlexBox gap="1rem" alignItems="Center">
          <ObjectStatus state={status.state}>{status.text}</ObjectStatus>
          {inv.number !== null ? <ObjectStatus state={tbai.state}>TicketBAI: {tbai.text}</ObjectStatus> : null}
          {inv.environment === "prep" ? <ObjectStatus state="Negative" inverted>TEST</ObjectStatus> : null}
          <RouterLink to="/workspaces/$id" params={{ id: inv.tenantId }}>Workspace</RouterLink>
          <Text>{eur(inv.totalCents)}</Text>
        </FlexBox>}
        actionsBar={actions} />}>
      <ObjectPageSection id="state" titleText="TicketBAI">
        <FlexBox direction="Column" gap="0.75rem">
          {error ? <MessageStrip design="Negative" hideCloseButton>{error.message}</MessageStrip> : null}
          <Answer inv={inv} />
          {preview.error ? <MessageStrip design="Negative" hideCloseButton>The PDF could not be opened: {preview.error}</MessageStrip> : null}
          {inv.mailError ? <MessageStrip design="Negative" hideCloseButton>The mail failed: {inv.mailError}. Send again.</MessageStrip> : null}
          {inv.number !== null ? (
            <Form layout={FORM_LAYOUT} accessibleMode="Display">
              <FormGroup>
                <FormItem labelContent={<Label showColon>Issued</Label>}><Text>{inv.issuedAt ? new Date(inv.issuedAt).toLocaleString("en-GB", { timeZone: "Europe/Madrid" }) : "—"}</Text></FormItem>
                <FormItem labelContent={<Label showColon>TBAI identifier</Label>}><Text>{inv.tbaiId ?? "—"}</Text></FormItem>
                {inv.tbaiCsv ? <FormItem labelContent={<Label showColon>CSV</Label>}><Text>{inv.tbaiCsv}</Text></FormItem> : null}
                <FormItem labelContent={<Label showColon>Mailed</Label>}><Text>{inv.mailedAt ? new Date(inv.mailedAt).toLocaleString("en-GB") : "Not yet"}</Text></FormItem>
                {inv.paidAt ? <FormItem labelContent={<Label showColon>Paid</Label>}><Text>{inv.paidAt}</Text></FormItem> : null}
                <FormItem labelContent={<Label showColon>Files</Label>}>
                  <FlexBox gap="1rem">
                    {showPreview}
                    {inv.hasPdf ? <Link href={`/files/invoices/${inv.id}.pdf`} icon="download">Download PDF</Link> : null}
                    {inv.xml ? <Link href={`/files/invoices/${inv.id}.xml`} icon="attachment-text-file">Signed XML</Link> : null}
                  </FlexBox>
                </FormItem>
              </FormGroup>
            </Form>
          ) : (
            <FlexBox direction="Column" gap="0.5rem">
              <Text>A draft: nothing is numbered or signed until Issue. Issuing needs the workspace's billing details, complete issuer settings and the certificate.</Text>
              <FlexBox>{showPreview}</FlexBox>
            </FlexBox>
          )}
          {received && inv.kind === "ordinary" && (inv.status === "open" || (inv.status === "rectified" && !inv.paidAt)) ? (
            <FlexBox alignItems="Center" gap="0.5rem">
              <Label for="paid-at" showColon>Paid on</Label>
              <DatePicker id="paid-at" formatPattern="yyyy-MM-dd" value={paidAt} onChange={(e) => setPaidAt(e.detail.value)} />
              <Button disabled={busy || !paidAt} onClick={() => act.mutate("paid")}>Mark paid</Button>
            </FlexBox>
          ) : null}
          {inv.status === "paid" || (inv.status === "rectified" && inv.paidAt) ? <FlexBox><Button design="Transparent" disabled={busy} onClick={() => act.mutate("unpaid")}>Mark unpaid (a mistake)</Button></FlexBox> : null}
        </FlexBox>
      </ObjectPageSection>
      <ObjectPageSection id="lines" titleText="Lines">
        <FlexBox direction="Column" gap="1rem">
          <FlexBox alignItems="Center" gap="0.5rem" wrap="Wrap">
            <Label for="due" showColon>Due</Label>
            <DatePicker id="due" formatPattern="yyyy-MM-dd" value={dueDate} readonly={!editable} onChange={(e) => { setDueDate(e.detail.value); setDirty(true); }} />
            {inv.kind === "corrective" ? (
              <>
                <Label for="reason" showColon>Reason</Label>
                <Select id="reason" disabled={!editable} value={code} onChange={(e) => { setCode(e.detail.selectedOption.getAttribute("value") as keyof typeof REASONS); setDirty(true); }}>
                  {Object.entries(REASONS).map(([k, v]) => <Option key={k} value={k}>{v}</Option>)}
                </Select>
              </>
            ) : null}
          </FlexBox>
          {problem && dirty ? <MessageStrip design="Information" hideCloseButton>{problem}</MessageStrip> : null}
          {inv.kind === "corrective" ? <Text>By differences: each line is what changes against the corrected invoice (negative to take off).</Text> : null}
          <GridForm name="Lines">
            <EditGrid title="Lines" columns={LINE_COLUMNS} rows={lines} readOnly={!editable} noExport
              newRow={() => ({ description: "", quantity: 1, unitPrice: 0, vatRate: 21 })}
              onChange={(next) => { setLines(next); setDirty(true); }} />
          </GridForm>
          <Text>{dirty ? "Unsaved changes — totals as last saved: " : "Totals: "}base {eur(inv.baseCents)} · VAT {eur(inv.vatCents)} · total {eur(inv.totalCents)}</Text>
        </FlexBox>
      </ObjectPageSection>
    </ObjectPage>
      {preview.dialog}
      {annulling ? (
        <Dialog open headerText="Annul this invoice?" onClose={() => setAnnulling(false)} style={{ width: "min(34rem, 90vw)" }}
          footer={<Bar design="Footer" endContent={<>
            <Button design="Negative" disabled={busy} onClick={() => { setAnnulling(false); act.mutate("annul"); }}>Annul</Button>
            <Button design="Transparent" onClick={() => setAnnulling(false)}>Cancel</Button>
          </>} />}>
          <Text>
            Annul only an invoice that should never have existed — issued by mistake, to the wrong workspace, twice.
            It tells Gipuzkoa to cancel the record; its number stays used. If the invoice was right but an amount or a line
            was wrong, issue a corrective invoice instead.
          </Text>
        </Dialog>
      ) : null}
    </>
  );
}

/** Gipuzkoa's answer: what it means and what to do next. */
function Answer({ inv }: { inv: Invoice }) {
  const messages = inv.tbaiMessages ?? [];
  const list = messages.map((m) => `${m.code} — ${m.es}`).join(" · ");
  if (inv.annulmentStatus && inv.annulmentStatus !== "received") {
    const am = (inv.annulmentMessages ?? []).map((m) => `${m.code} — ${m.es}`).join(" · ");
    return <MessageStrip design="Negative" hideCloseButton>The annulment was not received ({inv.annulmentStatus}): {am}. Annul again.</MessageStrip>;
  }
  if (inv.tbaiStatus === "pending") {
    return <MessageStrip design="Critical" hideCloseButton>Gipuzkoa has not received this file{list ? `: ${list}` : ""}. Resend it — nothing else can be issued until it is received.</MessageStrip>;
  }
  if (inv.tbaiStatus === "rejected") {
    return <MessageStrip design="Negative" hideCloseButton>Rejected: {list}. Fix the cause — the lines here, the workspace's billing details or the issuer settings — then Re-issue: same number, current date.</MessageStrip>;
  }
  if (inv.tbaiStatus === "received" && messages.length) {
    const ours = messages.some((m) => OURS.has(m.code));
    return (
      <MessageStrip design="Critical" hideCloseButton>
        Received with warnings: {list}. Fix them before the next invoice.
        {ours ? " A signature, chaining or licence warning means Confire's TicketBAI implementation is wrong: stop issuing and check it." : ""}
      </MessageStrip>
    );
  }
  return null;
}
