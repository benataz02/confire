import { createContext, useContext } from "react";
import type { ModelDef, ModelPatch } from "@confire/config-engine";
import type { RestoreBlock } from "../components/model-builder/versionDiff.ts";

// The panel's shell state as a context, in a module of its own on purpose: `createContext` makes a new
// context each time its module runs, and the provider imports the panel, which imports the chat, which
// reads this. Kept beside the provider, that cycle made Vite re-run it on any edit to the chat, and the
// mounted provider and its readers then held two different contexts ("outside AssistantProvider").
// Importing nothing of the panel, this module only re-runs when it is itself edited.

/** The model builder on screen, as the chat reaches it (model-assistant spec §5). */
export type ModelDraftHandle = {
  /** null on /models/new */
  id: string | null;
  definition(): ModelDef;
  dirty(): boolean;
  apply(patch: ModelPatch): void;
  restore(version: number): Promise<RestoreBlock | null>;
};

export type AssistantShell = {
  open: boolean;
  toggle(): void;
  close(): void;
  /** Mount and open the panel on the page's own chat, `text` (if any) put in its box: a report's Edit and chips. */
  openChat(text?: string): void;
  /** The last openChat: the panel goes back to the page's chat and fills its box each time `at` changes. */
  asked: { text?: string; at: number } | null;
  /** the configuration page has an edit still on its way to the server (read at send time; a ref, so
   *  flipping it per edit does not re-render the page and the shell) */
  dirty(): boolean;
  setDirty(b: boolean): void;
  /** per configuration: the fields with a question open in the panel (the page marks them) */
  questionKeys: Record<string, string[]>;
  setQuestionKeys(configId: string, keys: string[]): void;
  /** the model builder on screen, if any (its draft scope registers it) */
  modelDraft(): ModelDraftHandle | null;
  setModelDraft(h: ModelDraftHandle | null): void;
  /** `act` on the builder of `target` ("new" = /models/new) now, or once it registers */
  onModel(target: string, act: (h: ModelDraftHandle) => void): void;
  /** drops what waits for a builder: the user moved on (their next message) */
  clearModelQueue(): void;
};

export const AssistantShellContext = createContext<AssistantShell | null>(null);

export function useAssistantShell(): AssistantShell {
  const c = useContext(AssistantShellContext);
  if (!c) throw new Error("useAssistantShell outside AssistantProvider");
  return c;
}
