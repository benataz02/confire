import { starterModel, type ModelDef } from "@confire/config-engine";
import { copy, type Translate } from "./builderMessages.ts";

// The engine's starter model (config-engine `starterModel`, shared with the assistant), in the
// builder's language: only its words change, so checkModel says the same of both.
export function localStarter(name: string, t: Translate): ModelDef {
  const m = starterModel(name);
  m.structure.sections[0]!.title = copy(t, "MODEL_STARTER_SECTION", m.structure.sections[0]!.title);
  return m;
}
