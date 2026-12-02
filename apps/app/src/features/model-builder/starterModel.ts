import { ITEM_COL, ITEM_NAME_COL, QTY_COL, starterModel, type ModelDef } from "@confire/config-engine";
import { copy, type Translate } from "./builderMessages.ts";

// The engine's starter model (config-engine `starterModel`, shared with the assistant), in the
// builder's language: only its words change, so checkModel says the same of both.
export function localizeItems<T extends { title: string; columns: { key: string; label: string }[] }>(items: T, t: Translate): T {
  items.title = copy(t, "MODEL_ITEMS_TITLE", items.title);
  items.columns = items.columns.map((c) => ({
    ...c,
    label: c.key === ITEM_COL ? copy(t, "MODEL_ITEM_CODE", c.label)
      : c.key === ITEM_NAME_COL ? copy(t, "MODEL_ITEM_NAME", c.label)
      : c.key === QTY_COL ? copy(t, "MODEL_ITEM_QTY", c.label)
      : c.label,
  }));
  return items;
}

export function localStarter(name: string, t: Translate): ModelDef {
  const m = starterModel(name);
  localizeItems(m.tables![0]!, t);
  m.structure.sections[0]!.title = copy(t, "MODEL_STARTER_SECTION", m.structure.sections[0]!.title);
  return m;
}
