import type { ReactNode } from "react";
import { Form, FormGroup, FormItem, Input, Label, Text } from "@ui5/webcomponents-react";
import { BatchField } from "@confire/ui/configurator/ConfiguratorForm.tsx";
import { FORM_LAYOUT } from "@confire/ui/object-page/formLayout.ts";
import { EntityLink } from "@confire/ui/shell/EntityLink.tsx";
import { useI18n } from "../../i18n.ts";
import { useIsAdmin } from "../../orpc.ts";

/** Beside an input, the value needs the input's box (see `.confire-form-value`). In a fully
 *  read-only form every value is text, and the extra box would drop this one below the others. */
function fieldText(besideInput: boolean, node: ReactNode) {
  return besideInput ? <div className="confire-form-value">{node}</div> : node;
}

// The configuration's own attributes: its name, its model (its lines' item names it: never switched), its extra
// quantities. No draft state: each control commits on change (UI5 fires
// that on blur/Enter), and `required` + a negative valueState on the empty case is the Fiori way to
// say the same thing the message popover does — once there is a model, so an untouched new form is
// not an error yet. Display mode is text, or a link when the value names a record the user may
// open — the object page's read-only field. accessibleMode only announces it. The page's General
// ObjectPageSection titles it, as each ConfiguratorForm section titles its own.
export function GeneralForm({ locked, head, batches, batchesLabel, modelName, saving, onSave, onBatches }: {
  locked: boolean;
  head: { name: string; modelId: string };
  /** the extra quantities */
  batches: number[];
  /** quantities (one line) or multipliers (several) */
  batchesLabel: string;
  modelName?: string;
  saving: boolean;
  onSave: (patch: { name?: string }) => void;
  onBatches: (batches: number[]) => void;
}) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  // The model builder is admin-only. The link is hidden for everyone else; adminProcedure is
  // the boundary, same as the side nav.
  const isAdmin = useIsAdmin();
  const modelLabel = modelName ?? "";
  const modelValue = isAdmin && head.modelId && modelLabel
    ? <EntityLink route="/models" target={head.modelId}>{modelLabel}</EntityLink>
    : <Text>{modelLabel}</Text>;
  return (
    <Form accessibleName={t("CONFIG_GENERAL")} layout={FORM_LAYOUT}
      accessibleMode={locked ? "Display" : "Edit"} itemSpacing={locked ? "Large" : "Normal"}>
      <FormGroup>
        <FormItem labelContent={<Label showColon for={locked ? undefined : "cfg-name"} required>{t("CONFIG_NAME")}</Label>}>
          {locked ? <Text>{head.name}</Text> : (
          <Input id="cfg-name" value={head.name} style={{ width: "100%" }}
            disabled={saving}
            valueState={head.name.trim() || !head.modelId ? "None" : "Negative"}
            valueStateMessage={<div>{t("CONFIG_NAME_HINT")}</div>}
            onChange={(e) => {
              const v = (e.target.value ?? "").trim();
              if (v && v !== head.name) onSave({ name: v });
            }} />
          )}
        </FormItem>
        <FormItem labelContent={<Label showColon required>{t("CONFIG_MODEL")}</Label>}>
          {fieldText(!locked, modelValue)}
        </FormItem>
        <BatchField batches={batches} label={batchesLabel} onChange={locked ? undefined : onBatches} />
      </FormGroup>
    </Form>
  );
}
