import { canonicalJson, type Labels } from "@confire/config-engine";
import type { Section } from "@confire/ui/types.ts";
import type { Row } from "@confire/ui/types.ts";
import { toRecord, withDef, type ModelRow } from "../../features/model/record.ts";
import { modelSections } from "../../features/model/model.ts";
import { paramSections } from "../../features/model/parameter.ts";
import { tableSections } from "../../features/model/table.ts";
import type { Translate } from "./builderMessages.ts";

// The builder's half of the version diff (spec 2026-11-13-model-versions-design.md): the words
// config-engine's `modelChanges` shows a change in, lent by the builder's own declarations, and
// whether a restore may go ahead. The diff itself is the engine's, shared with the assistant.

/** The words for `modelChanges`, gathered from the builder's own declarations. */
export function diffLabels(t: Translate): Labels {
  const fields: Record<string, string> = {};
  const add = (prefix: string, list?: { key: string; label?: string }[]) => {
    for (const f of list ?? []) if (f.label) fields[prefix + f.key] = f.label;
  };
  const walk = (prefix: string, blocks: Pick<Section, "fields" | "groups" | "table" | "subsections">[]) => {
    for (const b of blocks) {
      add(prefix, b.fields);
      for (const g of b.groups ?? []) add(prefix, g.fields);
      if (b.table) add(`${prefix}${b.table.key}[].`, b.table.columns);
      walk(prefix, b.subsections ?? []);
    }
  };
  const model = modelSections(t);
  walk("", model);
  walk("parameters[].", paramSections(t));
  walk("tables[].", [...tableSections(t, "calc"), ...tableSections(t, "items")]);
  // The line tables' columns live in their component; these are the same words.
  Object.assign(fields, {
    "bom[].itemCode": t("MODEL_ITEM"), "bom[].condition": t("MODEL_CONDITION"), "bom[].qty": t("MODEL_QTY_PER"),
    "routing[].resource": t("MODEL_RESOURCE"), "routing[].runMinPerUnit": t("MODEL_RUN"), "routing[].ratePerHour": t("MODEL_RATE"),
    "constraints[].kind": t("MODEL_TYPE"),
    "parameters[]": t("MODEL_SECTION_PARAMS"), "constraints[]": t("MODEL_EXPR_CONSTRAINTS"),
    "bom[]": t("MODEL_BOM"), "routing[]": t("MODEL_ROUTING"), "history.mappings[]": t("MODEL_MAPPINGS"),
  });
  return { areas: Object.fromEntries(model.map((s) => [s.id, s.label])), fields, yes: t("MODEL_YES"), no: t("MODEL_NO") };
}

export type RestoreBlock = "dirty" | "stale" | "same";

/** Each refusal's words, for the Versions page's button and the assistant's restore alike. */
export const RESTORE_REFUSAL: Record<RestoreBlock, string> = {
  dirty: "MODEL_VERSION_RESTORE_DIRTY", stale: "MODEL_VERSION_RESTORE_STALE", same: "MODEL_VERSION_RESTORE_SAME",
};

/** Why restoring `target` cannot go ahead, or null — the one check for every restore. Unsaved edits
 *  would be overwritten ("dirty"). The record's baseline (as loaded or last saved) is what a restore
 *  is diffed against: once a newer version was stored elsewhere ("stale"), that diff would keep the
 *  newer edits and still be labelled a restore; and a version that is already the model ("same")
 *  changes nothing, so its label would land on a later save. Compared as records, so the record's
 *  own ordering (rules before tables) is no difference. */
export function restoreBlock(record: { dirty: boolean; baseline: Row | null; formData: Row }, newest: ModelRow, target: ModelRow): RestoreBlock | null {
  if (record.dirty) return "dirty";
  const loaded = record.baseline ?? record.formData;
  if (canonicalJson(loaded) !== canonicalJson(toRecord(newest))) return "stale";
  if (canonicalJson(withDef(() => target.definition)(loaded)) === canonicalJson(loaded)) return "same";
  return null;
}
