import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BusyIndicator, Button, Card, CardHeader, FlexBox, Form, FormGroup, FormItem, Input, Label, MessageStrip, ObjectStatus, Text, Title,
} from "@ui5/webcomponents-react";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { toast } from "@confire/ui/feedback/toast.ts";
import { client, orpc } from "../orpc.ts";
import { FieldsForm, type Field } from "../features/billing/FieldsForm.tsx";

// Confire as the issuer (spec §5.5 *Issuer settings*): its legal details, the TicketBAI licence and software
// block every file carries, and the certificate that signs the files and authenticates the POST. The
// certificate is an upload — renewing it is not a deploy — and the panel only ever sees whom it names and
// until when.

export const Route = createFileRoute("/settings")({ component: Settings });

const ISSUER_FIELDS: readonly Field[] = [
  { key: "legalName", label: "Legal name" }, { key: "nif", label: "NIF" }, { key: "street", label: "Address" },
  { key: "postalCode", label: "Postcode" }, { key: "city", label: "City" }, { key: "province", label: "Province" },
  { key: "iban", label: "IBAN (payment by transfer)" }, { key: "paymentTerms", label: "Payment terms (printed)", optional: true },
  { key: "tbaiLicense", label: "TicketBAI licence" }, { key: "developerNif", label: "Software developer NIF" },
  { key: "softwareName", label: "Software name" }, { key: "softwareVersion", label: "Software version" },
];
const DAY = 86_400_000;

const base64 = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

function Settings() {
  const qc = useQueryClient();
  const q = useQuery(orpc.billing.issuer.queryOptions());
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => { if (q.data?.settings) setForm(q.data.settings); }, [q.data?.settings]);
  const refresh = () => void qc.invalidateQueries({ queryKey: orpc.billing.issuer.key() });
  const save = useMutation({
    mutationFn: () => client.billing.saveIssuer(Object.fromEntries(ISSUER_FIELDS.map((f) => [f.key, form[f.key] ?? ""])) as never),
    onSuccess: () => { toast("Saved"); refresh(); },
  });
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const upload = useMutation({
    mutationFn: async () => client.billing.uploadCertificate({ p12: await base64(file!), password }),
    onSuccess: () => { toast("Certificate stored"); setFile(null); setPassword(""); refresh(); },
  });

  if (q.error) return <MessageStrip design="Negative" hideCloseButton style={{ margin: "1rem" }}>{q.error.message}</MessageStrip>;
  if (!q.data) return <BusyIndicator active style={{ width: "100%", marginTop: "3rem" }} />;
  const { certificate, complete, environment } = q.data;
  const left = certificate ? new Date(certificate.notAfter).getTime() - Date.now() : 0;

  return (
    <FlexBox direction="Column" gap="1rem" style={{ padding: "1rem 1.5rem 2rem", maxWidth: 820 }}>
      <Title level="H3">Settings</Title>
      <MessageStrip design={environment === "prod" ? "Information" : "Critical"} hideCloseButton>
        {environment === "prod"
          ? "TicketBAI production: invoices are real, numbered and sent to Gipuzkoa."
          : "TicketBAI pre-production (TICKETBAI_ENV=prep): every invoice is a TEST, numbered apart and never shown to tenants."}
      </MessageStrip>
      {!complete ? <MessageStrip design="Critical" hideCloseButton>Invoices cannot be issued until every field below and the certificate are set.</MessageStrip> : null}
      <Card header={<CardHeader titleText="Issuer" subtitleText="Confire as it appears on every invoice and TicketBAI file" />}>
        <FlexBox direction="Column" style={{ padding: "1rem", gap: "0.75rem" }}>
          {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
          <FieldsForm id="issuer" fields={ISSUER_FIELDS} values={form} onChange={(k, v) => setForm((f) => ({ ...f, [k]: v }))} />
          <FlexBox justifyContent="End"><Button design="Emphasized" disabled={save.isPending} onClick={() => save.mutate()}>Save</Button></FlexBox>
        </FlexBox>
      </Card>
      <Card header={<CardHeader titleText="Certificate" subtitleText="Signs the TicketBAI files and authenticates the submission (.p12 / .pfx)" />}>
        <FlexBox direction="Column" style={{ padding: "1rem", gap: "0.75rem" }}>
          {certificate ? (
            <>
              {left < 0 ? <MessageStrip design="Negative" hideCloseButton>The certificate has expired: nothing can be issued until its renewal is uploaded.</MessageStrip>
                : left < 30 * DAY ? <MessageStrip design="Critical" hideCloseButton>The certificate expires in {Math.ceil(left / DAY)} days: upload its renewal.</MessageStrip> : null}
              <Form layout={FORM_LAYOUT} accessibleMode="Display">
                <FormGroup>
                  <FormItem labelContent={<Label showColon>Subject</Label>}><Text>{certificate.subject}</Text></FormItem>
                  <FormItem labelContent={<Label showColon>Issued by</Label>}><Text>{certificate.issuer}</Text></FormItem>
                  <FormItem labelContent={<Label showColon>Valid until</Label>}>
                    <ObjectStatus state={left < 30 * DAY ? "Negative" : "Positive"}>{new Date(certificate.notAfter).toLocaleDateString("en-GB")}</ObjectStatus>
                  </FormItem>
                </FormGroup>
              </Form>
            </>
          ) : <Text>No certificate yet.</Text>}
          {upload.error ? <MessageStrip design="Negative" hideCloseButton>{upload.error.message}</MessageStrip> : null}
          <FlexBox alignItems="Center" gap="0.75rem" wrap="Wrap">
            <input type="file" accept=".p12,.pfx,application/x-pkcs12" aria-label="Certificate file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <Input type="Password" placeholder="Certificate password" accessibleName="Certificate password" value={password} onInput={(e) => setPassword(e.target.value)} />
            <Button disabled={!file || upload.isPending} onClick={() => upload.mutate()}>{certificate ? "Replace certificate" : "Upload certificate"}</Button>
          </FlexBox>
        </FlexBox>
      </Card>
    </FlexBox>
  );
}
