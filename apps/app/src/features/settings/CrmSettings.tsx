import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BusyIndicator, Button, Form, FormGroup, FormItem, Icon, Input, Label, MessageStrip, ObjectStatus, Text } from "@ui5/webcomponents-react";
import { EMPLOYEE_BANDS } from "@confire/db/crm";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { EditGrid } from "@confire/ui/list-report/EditGrid.tsx";
import { GridForm } from "@confire/ui/list-report/Grid.tsx";
import { FormField } from "@confire/ui/object-page/FormField.tsx";
import { toast } from "@confire/ui/feedback/toast.ts";
import type { FormField as Field, ListColumn, Row } from "@confire/ui/types.ts";
import { client, orpc } from "../../orpc.ts";
import { useT, type T } from "../crm/shared.tsx";
import { Block } from "./Block.tsx";
import "../crm/crm.css";

// Settings → CRM (CRM spec 2026-11-23 §5.4), admins of the CRM's workspace: the ICP rules fit reads and
// the month's budget, the questions research answers, the workspace's own provider keys (stored
// encrypted, never shown back). The fields and the grid are the object page's own (FormField, EditGrid);
// each block saves on its own, as every Settings block does. Saving recomputes every company's fit.

type S = Awaited<ReturnType<typeof client.crm.settings.get>>;
type Doc = Parameters<typeof client.crm.settings.save>[0];
const list = (v: unknown) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const docOf = (s: S): Doc => ({ icp: { ...s.icp, employees: s.icp.employees as Doc["icp"]["employees"] }, rubric: s.rubric, budgetUsd: s.budgetUsd });

export function CrmSettings() {
  const q = useQuery(orpc.crm.settings.get.queryOptions());
  if (q.error) return <MessageStrip design="Negative" hideCloseButton>{q.error.message}</MessageStrip>;
  if (!q.data) return <BusyIndicator active />;
  // Keyed by the saved settings: a save resets each block's draft to what the server now holds.
  const k = JSON.stringify(docOf(q.data));
  return (
    <>
      <IcpBlock key={`icp${k}`} s={q.data} />
      <RubricBlock key={`rubric${k}`} s={q.data} />
      <KeysBlock s={q.data} />
    </>
  );
}

function useSave(onDone?: () => void) {
  const t = useT();
  const qc = useQueryClient();
  return useMutation(orpc.crm.settings.save.mutationOptions({
    onSuccess: () => { onDone?.(); toast(t("CRM_SAVED")); void qc.invalidateQueries({ queryKey: orpc.crm.key() }); },
  }));
}

const icpFields = (t: T): Field[] => [
  { key: "countries", label: t("CRM_SETTINGS_COUNTRIES"), placeholder: "ES, PT", help: t("CRM_SETTINGS_LIST_HELP") },
  { key: "regions", label: t("CRM_SETTINGS_REGIONS"), placeholder: "Gipuzkoa, Navarra", help: t("CRM_SETTINGS_REGIONS_HELP") },
  { key: "employees", label: t("CRM_SETTINGS_BANDS"), placeholder: EMPLOYEE_BANDS.slice(1, 3).join(", "), help: t("CRM_SETTINGS_BANDS_HELP", EMPLOYEE_BANDS.join(", ")) },
  { key: "cnae", label: t("CRM_SETTINGS_CNAE"), placeholder: "25, 28", help: t("CRM_SETTINGS_CNAE_HELP") },
  { key: "budgetUsd", label: t("CRM_SETTINGS_BUDGET"), type: "number", help: t("CRM_SETTINGS_BUDGET_HELP"), validators: { min: 0, max: 10000 } },
];
// The object page's ⓘ beside a label (ObjectPageSection's HELP).
const HELP = { marginInlineStart: "0.375rem", cursor: "help", color: "var(--sapContent_NonInteractiveIconColor)" } as const;

function IcpBlock({ s }: { s: S }) {
  const t = useT();
  const save = useSave();
  const fields = useMemo(() => icpFields(t), [t("CRM_SETTINGS_COUNTRIES")]);
  const [r, setR] = useState<Row>(() => ({
    countries: s.icp.countries.join(", "), regions: s.icp.regions.join(", "), employees: s.icp.employees.join(", "),
    cnae: s.icp.cnae.join(", "), budgetUsd: s.budgetUsd,
  }));
  return (
    <Block id="crm-icp" title={t("CRM_SETTINGS_ICP")}
      actions={<Button design="Emphasized" disabled={save.isPending} onClick={() => save.mutate({
        ...docOf(s),
        icp: { countries: list(r.countries), regions: list(r.regions), employees: list(r.employees) as Doc["icp"]["employees"], cnae: list(r.cnae) },
        budgetUsd: Number(r.budgetUsd ?? 0),
      })}>{t("CRM_SAVE")}</Button>}>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      <Form layout={FORM_LAYOUT} accessibleMode="Edit">
        <FormGroup headerText={t("CRM_SETTINGS_ICP_RULES")}>
          {fields.map((f) => (
            <FormItem key={f.key} labelContent={
              <Label showColon>{f.label}{f.help ? <Icon name="message-information" title={f.help} accessibleName={f.help} style={HELP} /> : null}</Label>
            }>
              <FormField field={f} value={r[f.key]} formData={r} editable onChange={(v) => setR((x) => ({ ...x, [f.key]: v }))} />
            </FormItem>
          ))}
        </FormGroup>
      </Form>
    </Block>
  );
}

/** The questions research answers per company: a key (what a fact is stored under), the question, and
 *  whether a yes counts to fit. */
function RubricBlock({ s }: { s: S }) {
  const t = useT();
  const save = useSave();
  const [rows, setRows] = useState<Row[]>(() => s.rubric.map((q) => ({ key: q.key, question: q.question, kind: q.kind ?? "yes_no" })));
  // metaEditable: what makes EditGrid draw a cell as its input (the object page sets it on declared columns).
  const columns = useMemo<ListColumn[]>(() => [
    { key: "key", label: t("CRM_SETTINGS_KEY"), width: 200, required: true, metaEditable: true },
    { key: "question", label: t("CRM_SETTINGS_QUESTION"), required: true, metaEditable: true },
    { key: "kind", label: t("CRM_SETTINGS_KIND"), type: "enum", width: 150, metaEditable: true, options: [{ value: "yes_no", label: t("CRM_SETTINGS_YES_NO") }, { value: "text", label: t("CRM_SETTINGS_TEXT") }] },
  ], [t("CRM_SETTINGS_KEY")]);
  const rubric = () => rows.map((q) => ({ key: String(q.key ?? "").trim(), question: String(q.question ?? ""), kind: q.kind === "text" ? "text" as const : "yes_no" as const }));
  return (
    <Block id="crm-rubric" title={t("CRM_SETTINGS_RUBRIC")}
      actions={<Button design="Emphasized" disabled={save.isPending} onClick={() => save.mutate({ ...docOf(s), rubric: rubric() })}>{t("CRM_SAVE")}</Button>}>
      {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      <GridForm name={t("CRM_SETTINGS_RUBRIC")}>
        <EditGrid title={t("CRM_SETTINGS_RUBRIC")} table="rubric" columns={columns} rows={rows}
          newRow={() => ({ key: "", question: "", kind: "yes_no" })} onChange={setRows} />
      </GridForm>
    </Block>
  );
}

/** A provider key: typed, saved, then only "set" — never shown back. */
function KeysBlock({ s }: { s: S }) {
  const t = useT();
  const [typed, setTyped] = useState({ theirstack: "", fullenrich: "" });
  const save = useSave(() => setTyped({ theirstack: "", fullenrich: "" }));
  const row = (k: "theirstack" | "fullenrich") => (
    <div className="confire-crm-key" key={k}>
      <Label for={`crm-key-${k}`} showColon>{t(`CRM_SETTINGS_KEY_${k.toUpperCase()}`)}</Label>
      <ObjectStatus state={s.keys[k] ? "Positive" : "None"} showDefaultIcon>
        {t(s.keys[k] ? "CRM_SETTINGS_KEY_SET" : k === "theirstack" && s.serverTheirstack ? "CRM_SETTINGS_KEY_SERVER" : "CRM_SETTINGS_KEY_NONE")}
      </ObjectStatus>
      <Input id={`crm-key-${k}`} type="Password" value={typed[k]} placeholder={t(s.keys[k] ? "CRM_SETTINGS_KEY_REPLACE" : "CRM_SETTINGS_KEY_PASTE")}
        onInput={(e) => setTyped((x) => ({ ...x, [k]: e.target.value }))} />
      <Button design="Emphasized" disabled={!typed[k].trim() || save.isPending} onClick={() => save.mutate({ ...docOf(s), keys: { [k]: typed[k] } })}>{t("CRM_SETTINGS_KEY_SAVE")}</Button>
      {s.keys[k] ? <Button design="Transparent" icon="delete" disabled={save.isPending} onClick={() => save.mutate({ ...docOf(s), keys: { [k]: null } })}>{t("CRM_SETTINGS_KEY_REMOVE")}</Button> : null}
    </div>
  );
  return (
    <Block id="crm-keys" title={t("CRM_SETTINGS_KEYS")}>
      <div className="confire-crm-keys">
        <Text className="confire-crm-muted">{t("CRM_SETTINGS_KEYS_HELP")}</Text>
        {row("theirstack")}
        {row("fullenrich")}
        {save.error ? <MessageStrip design="Negative" hideCloseButton>{save.error.message}</MessageStrip> : null}
      </div>
    </Block>
  );
}
