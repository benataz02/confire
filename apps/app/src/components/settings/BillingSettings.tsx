import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  BusyIndicator, Button, Card, CardHeader, FlexBox, Form, FormGroup, FormItem, Input, Label, Link, List, ListItemCustom, MessageStrip,
  ObjectStatus, Text, Title, type InputPropTypes,
} from "@ui5/webcomponents-react";
import { FORM_LAYOUT } from "@confire/ui/formLayout.ts";
import { formatLocale } from "@confire/ui/format.ts";
import { toast } from "@confire/ui/toast.ts";
import { useI18n } from "../../i18n.ts";
import { orpc } from "../../orpc.ts";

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
      <Card header={<CardHeader titleText={i18n.getText("BILLING_TITLE")} subtitleText={i18n.getText("BILLING_CARD_SUB")} />}>
        <FlexBox direction="Column" style={{ padding: "1rem", gap: "0.75rem" }}>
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
              <FlexBox justifyContent="End">
                <Button design="Emphasized" disabled={save.isPending} onClick={() => save.mutate(form)}>{i18n.getText("BILLING_SAVE")}</Button>
              </FlexBox>
            </>
          )}
        </FlexBox>
      </Card>
      <Card header={<CardHeader titleText={i18n.getText("BILLING_INVOICES")} subtitleText={i18n.getText("BILLING_INVOICES_SUB")} />}>
        {invoices.isPending ? <BusyIndicator active style={{ padding: "1rem" }} />
          : !invoices.data?.length ? <Text style={{ padding: "1rem", display: "block" }}>{i18n.getText("BILLING_NO_INVOICES")}</Text>
          : (
            <List>
              {invoices.data.map((inv) => {
                const status = inv.overdue ? "overdue" : inv.status;
                return (
                  <ListItemCustom key={inv.id}>
                    <FlexBox alignItems="Center" justifyContent="SpaceBetween" style={{ width: "100%", padding: "0.5rem 0", gap: "1rem" }}>
                      <FlexBox direction="Column" style={{ gap: "0.25rem" }}>
                        <Title level="H6">{inv.series}-{inv.number} · {eur(inv.totalCents)}</Title>
                        <Text>{i18n.getText("BILLING_INVOICE_LINE", day(inv.issuedAt!), day(inv.dueDate))}</Text>
                      </FlexBox>
                      <FlexBox alignItems="Center" style={{ gap: "1rem" }}>
                        <ObjectStatus state={STATUS_STATE[status as keyof typeof STATUS_STATE] ?? "None"}>{i18n.getText(`BILLING_STATUS_${status}`)}</ObjectStatus>
                        <Link href={`/files/${slug}/invoices/${inv.id}.pdf`} icon="download">{i18n.getText("BILLING_DOWNLOAD")}</Link>
                      </FlexBox>
                    </FlexBox>
                  </ListItemCustom>
                );
              })}
            </List>
          )}
      </Card>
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

