import type { ReactNode } from "react";
import { Form, FormGroup, FormItem, Input, Label, Option, Select, Text } from "@ui5/webcomponents-react";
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

// The block's own attributes: its name on the quotation, its model, its batch quantities (the customer is the
// quotation's). No draft state: each control commits on change (UI5 fires
// that on blur/Enter), and `required` + a negative valueState on the empty case is the Fiori way to
// say the same thing the message popover does — once there is a model, so an untouched new form is
// not an error yet. Display mode is text, or a link when the value names a record the user may
// open — the object page's read-only field. accessibleMode only announces it. The page's General
// ObjectPageSection titles it, as each ConfiguratorForm section titles its own.
export function GeneralForm({ locked, clients, head, batches, modelName, models, saving, modelLocked, onSave, onModel, onBatches }: {
  locked: boolean;
  /** a portal quotation's block: its model was the customer's pick */
  clients: boolean;
  head: { name: string; modelId: string };
  batches: number[];
  modelName?: string;
  models: { id: string; name: string }[];
  saving: boolean;
  /** anything a model switch would throw away is entered: the field stops being editable */
  modelLocked: boolean;
  onSave: (patch: { name?: string }) => void;
  onModel: (modelId: string) => void;
  onBatches: (batches: number[]) => void;
}) {
  const i18n = useI18n();
  const t = (key: string, ...params: string[]) => i18n.getText(key, ...params);
  // The model builder is admin-only. The link is hidden for everyone else; adminProcedure is
  // the boundary, same as the side nav.
  const isAdmin = useIsAdmin();
  const modelReadOnly = locked || clients || modelLocked;
  const modelLabel = modelName || models.find((m) => m.id === head.modelId)?.name || "";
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
          {modelReadOnly ? (
            /* Switching the model wipes every entry, batch and table row, because a param key
               only means something inside its own model. Once there is anything to lose the
               field is read-only text, and a link for whoever may open the model. */
            fieldText(!locked, modelValue)
          ) : (
          <Select value={head.modelId} style={{ width: "100%" }}
            disabled={saving}
            onChange={(e) => {
              const v = e.detail.selectedOption.value ?? "";
              if (v && v !== head.modelId) onModel(v);
            }}>
            {models.map((m) => (
              <Option key={m.id} value={m.id}>{m.name}</Option>
            ))}
          </Select>
          )}
        </FormItem>
        <BatchField batches={batches} onChange={locked ? undefined : onBatches} />
      </FormGroup>
    </Form>
  );
}
