import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  BusyIndicator, Button, Form, FormGroup, FormItem, Input, Label, Link, MessageStrip, ObjectStatus, Table, TableCell,
  TableHeaderCell, TableHeaderRow, TableRow, Text, type InputPropTypes,
} from "@ui5/webcomponents-react";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { formatLocale } from "@confire/ui/format/format.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { useI18n } from "../../i18n.ts";
import { orpc } from "../../orpc.ts";
import { Block } from "./Block.tsx";

// Settings → Billing (admin-panel spec §5.4): the workspace's billing details — who Confire's invoices are
// addressed to — and the invoices Confire issued it, each a PDF. Changing the details never changes an
// issued invoice: each keeps its own copy. The server's rule names each bad field; the form shows it.

const FIELDS = [
  { key: "legalName", label: "BILLING_LEGAL_NAME" },
  { key: "nif", label: "BILLING_NIF" },
  { key: "street", label: "BILLING_STREET" },
  { key: "postalCode", label: "BILLING_POSTAL_CODE" },
  { key: "city", label: "BILLING_CITY" },
  { key: "province", label: "BILLING_PROVINCE" },
  { key: "email", label: "BILLING_EMAIL", type: "Email" },
] as const;
type Profile = Record<(typeof FIELDS)[number]["key"], string>;
const EMPTY: Profile = { legalName: "", nif: "", street: "", postalCode: "", city: "", province: "", email: "" };

const STATUS_STATE = { open: "Critical", overdue: "Negative", paid: "Positive", rectified: "Information", annulled: "None" } as const;

export function BillingSettings() {
  const i18n = useI18n();
  const qc = useQueryClient();
  const { slug } = useParams({ from: "/$slug" });
  const profile = useQuery(orpc.billing.profile.queryOptions());
  const invoices = useQuery(orpc.billing.invoices.queryOptions());
  const [form, setForm] = useState<Profile>(EMPTY);
  useEffect(() => { if (profile.data) setForm(profile.data); }, [profile.data]);
  const save = useMutation(orpc.billing.saveProfile.mutationOptions({
    onSuccess: () => { toast(i18n.getText("BILLING_SAVED")); void qc.invalidateQueries({ queryKey: orpc.billing.profile.key() }); },
  }));
  const fields = (save.error as { data?: { fields?: Partial<Profile> } } | null)?.data?.fields;
  const day = (d: Date | string) => new Date(d).toLocaleDateString(formatLocale());
  const eur = (cents: number) => new Intl.NumberFormat(formatLocale(), { style: "currency", currency: "EUR" }).format(cents / 100);

  return (
    <>
      <Block id="billing-details" title={i18n.getText("BILLING_TITLE")} subtitle={i18n.getText("BILLING_CARD_SUB")}>
        {profile.isPending ? <BusyIndicator active /> : (
          <>
            {save.error && !fields ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
            <Form layout={FORM_LAYOUT}>
              <FormGroup>
                {FIELDS.map((f) => (
                  <FormItem key={f.key} labelContent={<Label for={`billing-${f.key}`} required showColon>{i18n.getText(f.label)}</Label>}>
                    <Input id={`billing-${f.key}`} type={("type" in f ? f.type : "Text") as InputPropTypes["type"]} required value={form[f.key]}
                      valueState={fields?.[f.key] ? "Negative" : "None"}
                      valueStateMessage={fields?.[f.key] ? <div>{i18n.getText(`BILLING_ERR_${fields[f.key]}`)}</div> : undefined}
                      onInput={(e) => setForm((p) => ({ ...p, [f.key]: e.target.value }))} />
                  </FormItem>
                ))}
              </FormGroup>
            </Form>
            <Button design="Emphasized" style={{ alignSelf: "start" }} disabled={save.isPending} onClick={() => save.mutate(form)}>
              {i18n.getText("BILLING_SAVE")}
            </Button>
          </>
        )}
      </Block>
      <Block id="billing-invoices" title={i18n.getText("BILLING_INVOICES")} subtitle={i18n.getText("BILLING_INVOICES_SUB")}>
        <Table accessibleName={i18n.getText("BILLING_INVOICES")} overflowMode="Popin" loading={invoices.isPending} loadingDelay={0}
          noDataText={invoices.isPending ? "" : i18n.getText("BILLING_NO_INVOICES")}
          headerRow={
            <TableHeaderRow>
              <TableHeaderCell minWidth="8rem">{i18n.getText("BILLING_COL_INVOICE")}</TableHeaderCell>
              <TableHeaderCell minWidth="7rem">{i18n.getText("BILLING_COL_ISSUED")}</TableHeaderCell>
              <TableHeaderCell minWidth="7rem">{i18n.getText("BILLING_COL_DUE")}</TableHeaderCell>
              <TableHeaderCell minWidth="7rem">{i18n.getText("BILLING_COL_STATUS")}</TableHeaderCell>
              <TableHeaderCell minWidth="7rem" horizontalAlign="End">{i18n.getText("BILLING_COL_TOTAL")}</TableHeaderCell>
              <TableHeaderCell width="10rem"><span /></TableHeaderCell>
            </TableHeaderRow>
          }>
          {(invoices.data ?? []).map((inv) => {
            const status = inv.overdue ? "overdue" : inv.status;
            return (
              <TableRow key={inv.id} rowKey={inv.id}>
                <TableCell><Text style={{ fontFamily: "var(--sapFontBoldFamily)" }}>{inv.series}-{inv.number}</Text></TableCell>
                <TableCell><Text>{day(inv.issuedAt!)}</Text></TableCell>
                <TableCell><Text>{day(inv.dueDate)}</Text></TableCell>
                <TableCell>
                  <ObjectStatus state={STATUS_STATE[status as keyof typeof STATUS_STATE] ?? "None"}>{i18n.getText(`BILLING_STATUS_${status}`)}</ObjectStatus>
                </TableCell>
                <TableCell horizontalAlign="End"><Text>{eur(inv.totalCents)}</Text></TableCell>
                <TableCell><Link href={`/files/${slug}/invoices/${inv.id}.pdf`} icon="download">{i18n.getText("BILLING_DOWNLOAD")}</Link></TableCell>
              </TableRow>
            );
          })}
        </Table>
      </Block>
    </>
  );
}

/** The notice an admin sees on home and in Settings until the details exist (§5.4: existing workspaces
 *  are not sent back to onboarding). `onAdd` opens Settings → Billing. */
export function BillingNotice({ onAdd }: { onAdd: () => void }) {
  const i18n = useI18n();
  const q = useQuery(orpc.billing.profile.queryOptions());
  if (q.data !== null) return null;
  return (
    <MessageStrip design="Critical" hideCloseButton>
      {i18n.getText("BILLING_NOTICE")}{" "}
      <Button design="Transparent" onClick={onAdd}>{i18n.getText("BILLING_NOTICE_ACTION")}</Button>
    </MessageStrip>
  );
}

